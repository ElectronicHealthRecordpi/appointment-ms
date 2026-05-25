import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy, RpcException } from '@nestjs/microservices';
import { AppointmentStatus } from '@prisma/client';
import { catchError, firstValueFrom } from 'rxjs';
import { BasePrismaService } from 'src/common/base-prisma.service';
import { PaginationDto } from 'src/common/dto/pagination.dto';
import { NATS_SERVICE } from 'src/config/services';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { UpdateAppointmentDto } from './dto/update-appointment.dto';

/** Map JavaScript getUTCDay() → Prisma daysOfWeek enum values */
const JS_DAY_TO_SCHEDULE_DAY: Record<number, string> = {
    0: 'Sunday',
    1: 'Monday',
    2: 'Tuesday',
    3: 'Wednesday',
    4: 'Thursday',
    5: 'Friday',
    6: 'Saturday',
};

@Injectable()
export class AppointmentsService extends BasePrismaService {
    protected readonly logger = new Logger(AppointmentsService.name);

    constructor(@Inject(NATS_SERVICE) private readonly natsClient: ClientProxy) {
        super();
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // Helpers
    // ─────────────────────────────────────────────────────────────────────────────

    /** Extract total UTC minutes from an ISO-8601 string (date or time). */
    private toUTCMinutes(isoString: string): number {
        const d = new Date(isoString);
        return d.getUTCHours() * 60 + d.getUTCMinutes();
    }

    /** Format UTC time for human-readable error messages. */
    private formatUTCTime(isoString: string): string {
        const d = new Date(isoString);
        return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    }

    /** Return the day-of-week string matching Prisma's daysOfWeek enum for a given ISO date. */
    private getDayOfWeek(isoDate: string): string {
        return JS_DAY_TO_SCHEDULE_DAY[new Date(isoDate).getUTCDay()];
    }

    /**
     * Fetches a DoctorSchedule from doctor-ms via NATS and validates:
     * 1. Schedule exists and belongs to the given doctor.
     * 2. Schedule is active (not deleted).
     * 3. The appointmentDate falls on the schedule's dayOfWeek.
     * 4. startTime and endTime fall within the schedule's time window.
     *
     * Returns the schedule record so callers can use it without a second lookup.
     */
    private async fetchAndValidateSchedule(
        scheduleId: string,
        doctorId: string,
        appointmentDate: string,
        startTime: string,
        endTime: string,
    ): Promise<any> {
        // ── 1. Fetch schedule ─────────────────────────────────────────────────────
        const schedule = await firstValueFrom(
            this.natsClient
                .send({ cmd: 'find-one-doctor-schedule' }, { id: scheduleId })
                .pipe(
                    catchError(() => {
                        throw new RpcException({
                            status: HttpStatus.UNPROCESSABLE_ENTITY,
                            message: `El horario con ID ${scheduleId} no existe en el sistema`,
                        });
                    }),
                ),
        );

        // ── 2. Ownership: schedule must belong to the given doctor ────────────────
        if (schedule.doctorId !== doctorId) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: 'El horario no pertenece al doctor indicado',
            });
        }

        // ── 3. Schedule must be active ────────────────────────────────────────────
        if (!schedule.isActive || schedule.isDeleted) {
            throw new RpcException({
                status: HttpStatus.CONFLICT,
                message: `El horario con ID ${scheduleId} no está activo actualmente`,
            });
        }

        // ── 4. Day-of-week must match ─────────────────────────────────────────────
        const appointmentDay = this.getDayOfWeek(appointmentDate);
        if (appointmentDay !== schedule.dayOfWeek) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: `El horario es para el día ${schedule.dayOfWeek}, pero la fecha elegida cae en ${appointmentDay}`,
            });
        }

        // ── 5. Appointment times must fall inside the schedule window ─────────────
        const scheduleStart = this.toUTCMinutes(schedule.startTime);
        const scheduleEnd = this.toUTCMinutes(schedule.endTime);
        const apptStart = this.toUTCMinutes(startTime);
        const apptEnd = this.toUTCMinutes(endTime);

        if (apptStart < scheduleStart || apptEnd > scheduleEnd) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message:
                    `La cita debe estar dentro del horario de atención ` +
                    `(${this.formatUTCTime(schedule.startTime)} – ${this.formatUTCTime(schedule.endTime)}). ` +
                    `Recibido: ${this.formatUTCTime(startTime)} – ${this.formatUTCTime(endTime)}`,
            });
        }

        // ── 6. Appointment duration sanity check ──────────────────────────────────
        if (apptStart >= apptEnd) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: 'La hora de inicio de la cita debe ser anterior a la hora de fin',
            });
        }

        return schedule;
    }

    /**
     * Checks for time-overlap conflicts in the doctor's calendar for the given date.
     * Throws RpcException(CONFLICT) if a slot is already taken.
     *
     * Overlap condition: existingStart < newEnd  AND  existingEnd > newStart
     * (excludes CANCELLED appointments)
     */
    private async assertNoConflict(
        doctorId: string,
        appointmentDate: string,
        startTime: string,
        endTime: string,
        excludeId?: string,
    ): Promise<void> {
        const conflict = await this.appointment.findFirst({
            where: {
                doctorId,
                appointmentDate: new Date(appointmentDate),
                status: { not: AppointmentStatus.CANCELLED },
                AND: [{ startTime: { lt: endTime } }, { endTime: { gt: startTime } }],
                ...(excludeId ? { id: { not: excludeId } } : {}),
            },
        });

        if (conflict) {
            throw new RpcException({
                status: HttpStatus.CONFLICT,
                message:
                    `El doctor ya tiene una cita registrada que se superpone con el horario ` +
                    `${this.formatUTCTime(startTime)}–${this.formatUTCTime(endTime)} ` +
                    `el ${new Date(appointmentDate).toISOString().slice(0, 10)}`,
            });
        }
    }

    /**
     * Prevents the same patient from booking the same doctor in overlapping
     * slots on the same day.
     */
    private async assertNoPatientConflict(
        patientId: string,
        doctorId: string,
        appointmentDate: string,
        startTime: string,
        endTime: string,
        excludeId?: string,
    ): Promise<void> {
        const conflict = await this.appointment.findFirst({
            where: {
                patientId,
                doctorId,
                appointmentDate: new Date(appointmentDate),
                status: { not: AppointmentStatus.CANCELLED },
                AND: [{ startTime: { lt: endTime } }, { endTime: { gt: startTime } }],
                ...(excludeId ? { id: { not: excludeId } } : {}),
            },
        });

        if (conflict) {
            throw new RpcException({
                status: HttpStatus.CONFLICT,
                message: `El paciente ya tiene una cita con este doctor en ese horario`,
            });
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CRUD
    // ─────────────────────────────────────────────────────────────────────────────

    async create(dto: CreateAppointmentDto) {
        const { patientId, doctorId, scheduleId, appointmentDate, startTime, endTime, reason, notes, userId } = dto;

        // Appointment date must be in the future
        if (new Date(appointmentDate) <= new Date()) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: 'La fecha de la cita debe ser en el futuro',
            });
        }

        // Full schedule validation (NATS → doctor-ms)
        await this.fetchAndValidateSchedule(scheduleId, doctorId, appointmentDate, startTime, endTime);

        // Doctor conflict
        await this.assertNoConflict(doctorId, appointmentDate, startTime, endTime);

        // Patient duplicate
        await this.assertNoPatientConflict(patientId, doctorId, appointmentDate, startTime, endTime);

        return this.appointment.create({
            data: {
                patientId,
                doctorId,
                scheduleId,
                userId: userId ?? null,
                appointmentDate: new Date(appointmentDate),
                startTime,
                endTime,
                reason,
                notes,
            },
        });
    }

    async findAll(dto: PaginationDto) {
        const { page, limit } = dto;
        return this.findPaginated(this.appointment, page, limit, {
            orderBy: { appointmentDate: 'desc' },
        });
    }

    async findOne(id: string) {
        await this.ensureExists(this.appointment, id, 'Cita');
        return this.appointment.findUnique({
            where: { id },
            include: { appointmentCancellation: true },
        });
    }

    async update(id: string, dto: UpdateAppointmentDto) {
        const existing = await this.appointment.findUnique({ where: { id } });
        if (!existing) {
            throw new RpcException({
                status: HttpStatus.NOT_FOUND,
                message: `Cita con ID ${id} no encontrada`,
            });
        }

        if (existing.status === AppointmentStatus.CANCELLED) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: 'No se puede modificar una cita cancelada',
            });
        }

        if (existing.status === AppointmentStatus.COMPLETED) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: 'No se puede modificar una cita completada',
            });
        }

        const { scheduleId, doctorId, appointmentDate, startTime, endTime, status, ...rest } = dto;

        const resolvedDoctorId = doctorId ?? existing.doctorId;
        const resolvedDate = appointmentDate ?? existing.appointmentDate.toISOString();
        const resolvedStart = startTime ?? existing.startTime;
        const resolvedEnd = endTime ?? existing.endTime;
        const resolvedScheduleId = scheduleId ?? existing.scheduleId;

        // Re-validate schedule if any scheduling field changed
        const schedulingChanged =
            scheduleId || doctorId || appointmentDate || startTime || endTime;

        if (schedulingChanged) {
            if (appointmentDate && new Date(appointmentDate) <= new Date()) {
                throw new RpcException({
                    status: HttpStatus.BAD_REQUEST,
                    message: 'La fecha de la cita debe ser en el futuro',
                });
            }

            await this.fetchAndValidateSchedule(
                resolvedScheduleId,
                resolvedDoctorId,
                resolvedDate,
                resolvedStart,
                resolvedEnd,
            );
            await this.assertNoConflict(resolvedDoctorId, resolvedDate, resolvedStart, resolvedEnd, id);
            await this.assertNoPatientConflict(
                existing.patientId,
                resolvedDoctorId,
                resolvedDate,
                resolvedStart,
                resolvedEnd,
                id,
            );
        }

        return this.appointment.update({
            where: { id },
            data: {
                ...rest,
                ...(scheduleId && { scheduleId }),
                ...(doctorId && { doctorId }),
                ...(appointmentDate && { appointmentDate: new Date(appointmentDate) }),
                ...(startTime && { startTime }),
                ...(endTime && { endTime }),
                ...(status && { status }),
            },
        });
    }

    async remove(id: string) {
        await this.ensureExists(this.appointment, id, 'Cita');
        await this.appointment.delete({ where: { id } });
        return { message: `Cita con ID ${id} eliminada correctamente` };
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // Queries
    // ─────────────────────────────────────────────────────────────────────────────

    async findByPatient(patientId: string, dto: PaginationDto) {
        return this.findPaginated(this.appointment, dto.page, dto.limit, {
            where: { patientId },
            include: { appointmentCancellation: true },
            orderBy: { appointmentDate: 'desc' },
        });
    }

    async findByDoctor(doctorId: string, dto: PaginationDto) {
        return this.findPaginated(this.appointment, dto.page, dto.limit, {
            where: { doctorId },
            include: { appointmentCancellation: true },
            orderBy: { appointmentDate: 'desc' },
        });
    }

    async findByDate(doctorId: string, date: string) {
        const day = new Date(date);
        day.setUTCHours(0, 0, 0, 0);
        const nextDay = new Date(day);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);

        const appointments = await this.appointment.findMany({
            where: {
                doctorId,
                appointmentDate: { gte: day, lt: nextDay },
                status: { not: AppointmentStatus.CANCELLED },
            },
            orderBy: { startTime: 'asc' },
        });

        return {
            doctorId,
            date: day.toISOString().slice(0, 10),
            total: appointments.length,
            data: appointments,
        };
    }

    /**
     * Returns whether the given doctor schedule has any free capacity on a date.
     * Also provides a list of already-taken time slots so the client can present
     * available sub-slots.
     */
    async checkScheduleAvailability(doctorId: string, scheduleId: string, date: string) {
        // Validate the schedule exists and is active on that day
        const schedule = await firstValueFrom(
            this.natsClient
                .send({ cmd: 'find-one-doctor-schedule' }, { id: scheduleId })
                .pipe(
                    catchError(() => {
                        throw new RpcException({
                            status: HttpStatus.UNPROCESSABLE_ENTITY,
                            message: `El horario con ID ${scheduleId} no existe en el sistema`,
                        });
                    }),
                ),
        );

        if (schedule.doctorId !== doctorId) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: 'El horario no pertenece al doctor indicado',
            });
        }

        if (!schedule.isActive || schedule.isDeleted) {
            return {
                available: false,
                reason: 'El horario no está activo',
                schedule,
                takenSlots: [],
            };
        }

        const appointmentDay = this.getDayOfWeek(date);
        if (appointmentDay !== schedule.dayOfWeek) {
            return {
                available: false,
                reason: `El horario opera los días ${schedule.dayOfWeek}; la fecha indicada es ${appointmentDay}`,
                schedule,
                takenSlots: [],
            };
        }

        const day = new Date(date);
        day.setUTCHours(0, 0, 0, 0);
        const nextDay = new Date(day);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);

        const takenAppointments = await this.appointment.findMany({
            where: {
                doctorId,
                scheduleId,
                appointmentDate: { gte: day, lt: nextDay },
                status: { not: AppointmentStatus.CANCELLED },
            },
            select: { id: true, startTime: true, endTime: true, status: true },
            orderBy: { startTime: 'asc' },
        });

        return {
            available: takenAppointments.length === 0,
            schedule: {
                id: schedule.id,
                dayOfWeek: schedule.dayOfWeek,
                startTime: this.formatUTCTime(schedule.startTime),
                endTime: this.formatUTCTime(schedule.endTime),
                officeId: schedule.officeId,
            },
            date: day.toISOString().slice(0, 10),
            takenSlots: takenAppointments.map((a: any) => ({
                appointmentId: a.id,
                startTime: this.formatUTCTime(a.startTime),
                endTime: this.formatUTCTime(a.endTime),
                status: a.status,
            })),
        };
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // Status transitions
    // ─────────────────────────────────────────────────────────────────────────────

    async cancelAppointment(id: string, cancelledBy: string, reason: string, requestingUserId?: string, userRole?: string) {
        const appointment = await this.appointment.findUnique({ where: { id } });

        if (!appointment) {
            throw new RpcException({
                status: HttpStatus.NOT_FOUND,
                message: `Cita con ID ${id} no encontrada`,
            });
        }

        if (appointment.status === AppointmentStatus.CANCELLED) {
            throw new RpcException({
                status: HttpStatus.CONFLICT,
                message: 'La cita ya está cancelada',
            });
        }

        if (appointment.status === AppointmentStatus.COMPLETED) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: 'No se puede cancelar una cita que ya fue completada',
            });
        }

        // Ownership check for PATIENT role
        if (userRole === 'PATIENT' && requestingUserId) {
            if (appointment.userId && appointment.userId !== requestingUserId) {
                throw new RpcException({
                    status: HttpStatus.FORBIDDEN,
                    message: 'No tienes permiso para cancelar esta cita',
                });
            }
        }

        return this.$transaction(async (tx) => {
            const updated = await tx.appointment.update({
                where: { id },
                data: { status: AppointmentStatus.CANCELLED },
            });

            await tx.appointmentCancellation.create({
                data: {
                    appointmentId: id,
                    cancelledBy,
                    reason,
                },
            });

            return updated;
        });
    }

    async confirmAppointment(id: string) {
        const appointment = await this.appointment.findUnique({ where: { id } });

        if (!appointment) {
            throw new RpcException({
                status: HttpStatus.NOT_FOUND,
                message: `Cita con ID ${id} no encontrada`,
            });
        }

        if (appointment.status !== AppointmentStatus.PENDING) {
            throw new RpcException({
                status: HttpStatus.CONFLICT,
                message: `Solo se pueden confirmar citas en estado PENDING. Estado actual: ${appointment.status}`,
            });
        }

        return this.appointment.update({
            where: { id },
            data: { status: AppointmentStatus.CONFIRMED },
        });
    }

    async completeAppointment(id: string) {
        const appointment = await this.appointment.findUnique({ where: { id } });

        if (!appointment) {
            throw new RpcException({
                status: HttpStatus.NOT_FOUND,
                message: `Cita con ID ${id} no encontrada`,
            });
        }

        if (appointment.status === AppointmentStatus.CANCELLED) {
            throw new RpcException({
                status: HttpStatus.CONFLICT,
                message: 'No se puede completar una cita cancelada',
            });
        }

        if (appointment.status === AppointmentStatus.COMPLETED) {
            throw new RpcException({
                status: HttpStatus.CONFLICT,
                message: 'La cita ya fue marcada como completada',
            });
        }

        return this.appointment.update({
            where: { id },
            data: { status: AppointmentStatus.COMPLETED },
        });
    }
}
