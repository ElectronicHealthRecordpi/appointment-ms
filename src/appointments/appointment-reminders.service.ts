import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ClientProxy } from '@nestjs/microservices';
import { AppointmentStatus } from '@prisma/client';
import { firstValueFrom } from 'rxjs';
import { BasePrismaService } from 'src/common/base-prisma.service';
import { NATS_SERVICE } from 'src/config/services';

/** How far ahead of the appointment the reminder is sent. */
const REMINDER_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Periodically emits `appointment.reminder.due` events for appointments
 * starting within the next 24 hours.
 *
 * Idempotent: an appointment is only emitted once per scheduled date —
 * `reminderSentAt` is set right after the event is queued, and the query
 * filters on `reminderSentAt: null`. If emitting fails the flag is not
 * set, so the next run retries.
 */
@Injectable()
export class AppointmentRemindersService extends BasePrismaService {
    protected readonly logger = new Logger(AppointmentRemindersService.name);

    constructor(@Inject(NATS_SERVICE) private readonly natsClient: ClientProxy) {
        super();
    }

    @Cron(CronExpression.EVERY_10_MINUTES)
    async sendUpcomingReminders(): Promise<void> {
        const now = new Date();
        const windowEnd = new Date(now.getTime() + REMINDER_WINDOW_MS);

        // startTime is stored as a full ISO-8601 UTC string, so a lexicographic
        // range comparison matches the instant the appointment starts.
        const dueAppointments = await this.appointment.findMany({
            where: {
                reminderSentAt: null,
                status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
                startTime: { gt: now.toISOString(), lte: windowEnd.toISOString() },
            },
        });

        if (dueAppointments.length === 0) return;

        this.logger.log(`Enviando ${dueAppointments.length} recordatorio(s) de citas próximas`);

        for (const appointment of dueAppointments) {
            try {
                await firstValueFrom(
                    this.natsClient.emit('appointment.reminder.due', {
                        appointmentId: appointment.id,
                        patientId: appointment.patientId,
                        doctorId: appointment.doctorId,
                        appointmentDate: appointment.appointmentDate,
                        startTime: appointment.startTime,
                        endTime: appointment.endTime,
                        reason: appointment.reason,
                    }),
                );
                await this.appointment.update({
                    where: { id: appointment.id },
                    data: { reminderSentAt: new Date() },
                });
            } catch (err) {
                // Not marked as sent → the next cron run will retry this appointment
                this.logger.warn(
                    `No se pudo emitir el recordatorio de la cita ${appointment.id}: ${err?.message ?? err}`,
                );
            }
        }
    }
}
