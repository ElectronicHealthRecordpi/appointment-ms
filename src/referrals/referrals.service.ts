import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy, RpcException } from '@nestjs/microservices';
import { ReferralStatus } from '@prisma/client';
import { catchError, firstValueFrom } from 'rxjs';
import { AppointmentsService } from 'src/appointments/appointments.service';
import { BasePrismaService } from 'src/common/base-prisma.service';
import { PaginationDto } from 'src/common/dto/pagination.dto';
import { NATS_SERVICE } from 'src/config/services';
import { CreateReferralDto } from './dto/create-referral.dto';

@Injectable()
export class ReferralsService extends BasePrismaService {
    protected readonly logger = new Logger(ReferralsService.name);

    constructor(
        @Inject(NATS_SERVICE) private readonly natsClient: ClientProxy,
        private readonly appointmentsService: AppointmentsService,
    ) {
        super();
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // Helpers
    // ─────────────────────────────────────────────────────────────────────────────

    /** NATS request that converts "not found / unavailable" into an RpcException. */
    private async natsRequest(pattern: any, payload: any, errorMessage: string): Promise<any> {
        return firstValueFrom(
            this.natsClient.send(pattern, payload).pipe(
                catchError(() => {
                    throw new RpcException({
                        status: HttpStatus.UNPROCESSABLE_ENTITY,
                        message: errorMessage,
                    });
                }),
            ),
        );
    }

    /**
     * Emits a fire-and-forget NATS event for the notifications pipeline.
     * Never throws: a notification failure must not break the business operation.
     */
    private async emitEvent(pattern: any, payload: Record<string, any>): Promise<void> {
        try {
            await firstValueFrom(this.natsClient.emit(pattern, payload));
        } catch (err) {
            this.logger.warn(
                `No se pudo emitir el evento ${JSON.stringify(pattern)}: ${err?.message ?? err}`,
            );
        }
    }

    /** Best-effort lookups used only to enrich notification payloads. */
    private async tryLookup(pattern: any, payload: any): Promise<any | null> {
        try {
            return await firstValueFrom(this.natsClient.send(pattern, payload));
        } catch {
            return null;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // Use cases
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * A (general) doctor refers a patient to a specialist, booking a real
     * appointment through the exact same validation path as a normal booking.
     * The referral starts in PENDING_CONFIRMATION until the specialist confirms.
     */
    async create(dto: CreateReferralDto) {
        const {
            patientId,
            specialistId,
            specialtyId,
            reason,
            presumptiveDiagnosis,
            appointment,
            referringDoctorId,
        } = dto;

        if (specialistId === referringDoctorId) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: 'Un doctor no puede derivar un paciente hacia sí mismo',
            });
        }

        // ── Cross-service validation (patient, specialty, specialist) ───────────
        const patient = await this.natsRequest(
            { cmd: 'find-one-patient' },
            { id: patientId },
            `El paciente con ID ${patientId} no existe en el sistema`,
        );

        const specialty = await this.natsRequest(
            { cmd: 'find-one-specialty' },
            { id: specialtyId },
            `La especialidad con ID ${specialtyId} no existe en el sistema`,
        );

        const specialist = await this.natsRequest(
            { cmd: 'find-one-doctor' },
            { id: specialistId },
            `El especialista con ID ${specialistId} no existe en el sistema`,
        );

        // The specialist must actually hold the destination specialty
        const doctorSpecialties = await this.natsRequest(
            { cmd: 'find-doctor-specialties' },
            { doctorId: specialistId },
            `No se pudieron obtener las especialidades del doctor ${specialistId}`,
        );
        const hasSpecialty = (doctorSpecialties?.specialties ?? []).some(
            (s: any) => s.id === specialtyId,
        );
        if (!hasSpecialty) {
            throw new RpcException({
                status: HttpStatus.BAD_REQUEST,
                message: `El doctor ${specialist.name} ${specialist.lastName} no tiene asignada la especialidad "${specialty.name}"`,
            });
        }

        // ── The derived appointment reuses the normal booking mechanism ─────────
        const createdAppointment = await this.appointmentsService.create({
            patientId,
            doctorId: specialistId,
            scheduleId: appointment.scheduleId,
            appointmentDate: appointment.appointmentDate,
            startTime: appointment.startTime,
            endTime: appointment.endTime,
            reason,
            notes: appointment.notes,
            userId: referringDoctorId,
        });

        const referral = await this.referral.create({
            data: {
                patientId,
                referringDoctorId,
                specialistId,
                specialtyId,
                reason,
                presumptiveDiagnosis,
                appointmentId: createdAppointment.id,
            },
        });

        // ── Notification event (non-blocking) ───────────────────────────────────
        await this.emitEvent('referral.created', {
            referralId: referral.id,
            appointmentId: createdAppointment.id,
            patientId,
            specialistId,
            referringDoctorId,
            patientName: `${patient.name} ${patient.lastName}`,
            specialistName: `${specialist.name} ${specialist.lastName}`,
            specialtyName: specialty.name,
            reason,
            appointmentDate: appointment.appointmentDate,
            startTime: appointment.startTime,
            endTime: appointment.endTime,
        });

        return this.referral.findUnique({
            where: { id: referral.id },
            include: { appointment: true },
        });
    }

    /** Specialist confirms the derived appointment. */
    async confirm(id: string, specialistId: string) {
        const referral = await this.findPendingForSpecialist(id, specialistId);

        // confirmAppointment logs the change and syncs the referral to CONFIRMED
        const appointment = await this.appointmentsService.confirmAppointment(
            referral.appointmentId,
            specialistId,
        );

        const [specialty, patient] = await Promise.all([
            this.tryLookup({ cmd: 'find-one-specialty' }, { id: referral.specialtyId }),
            this.tryLookup({ cmd: 'find-one-patient' }, { id: referral.patientId }),
        ]);

        await this.emitEvent('referral.confirmed', {
            referralId: referral.id,
            appointmentId: referral.appointmentId,
            patientId: referral.patientId,
            specialistId,
            referringDoctorId: referral.referringDoctorId,
            patientName: patient ? `${patient.name} ${patient.lastName}` : undefined,
            specialtyName: specialty?.name,
            appointmentDate: appointment.appointmentDate,
            startTime: appointment.startTime,
            endTime: appointment.endTime,
        });

        return this.referral.findUnique({
            where: { id: referral.id },
            include: { appointment: true },
        });
    }

    /** Specialist rejects the referral; the appointment is cancelled and the slot freed. */
    async reject(id: string, specialistId: string, reason?: string) {
        const referral = await this.findPendingForSpecialist(id, specialistId);

        // Final state first — the cancellation sync must not override it
        await this.referral.update({
            where: { id: referral.id },
            data: {
                status: ReferralStatus.REJECTED,
                rejectionReason: reason ?? null,
            },
        });

        // Reuses the normal cancellation path (frees the slot, writes the audit log)
        await this.appointmentsService.cancelAppointment(
            referral.appointmentId,
            specialistId,
            reason
                ? `Derivación rechazada: ${reason}`
                : 'Derivación rechazada por el especialista',
        );

        const [specialty, patient, referringDoctor] = await Promise.all([
            this.tryLookup({ cmd: 'find-one-specialty' }, { id: referral.specialtyId }),
            this.tryLookup({ cmd: 'find-one-patient' }, { id: referral.patientId }),
            this.tryLookup({ cmd: 'find-one-doctor' }, { id: referral.referringDoctorId }),
        ]);

        await this.emitEvent('referral.rejected', {
            referralId: referral.id,
            appointmentId: referral.appointmentId,
            patientId: referral.patientId,
            specialistId,
            referringDoctorId: referral.referringDoctorId,
            patientName: patient ? `${patient.name} ${patient.lastName}` : undefined,
            referringDoctorName: referringDoctor
                ? `${referringDoctor.name} ${referringDoctor.lastName}`
                : undefined,
            specialtyName: specialty?.name,
            rejectionReason: reason,
        });

        return this.referral.findUnique({
            where: { id: referral.id },
            include: { appointment: true },
        });
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // Queries
    // ─────────────────────────────────────────────────────────────────────────────

    async findOne(id: string) {
        await this.ensureExists(this.referral, id, 'Derivación');
        return this.referral.findUnique({
            where: { id },
            include: {
                appointment: {
                    include: { appointmentCancellation: true, statusLogs: { orderBy: { changedAt: 'asc' } } },
                },
            },
        });
    }

    async findByPatient(patientId: string, dto: PaginationDto) {
        return this.findPaginated(this.referral, dto.page, dto.limit, {
            where: { patientId },
            include: { appointment: true },
            orderBy: { referralDate: 'desc' },
        });
    }

    async findBySpecialist(specialistId: string, dto: PaginationDto) {
        return this.findPaginated(this.referral, dto.page, dto.limit, {
            where: { specialistId },
            include: { appointment: true },
            orderBy: { referralDate: 'desc' },
        });
    }

    // ─────────────────────────────────────────────────────────────────────────────

    /** Loads a referral ensuring it belongs to the specialist and awaits confirmation. */
    private async findPendingForSpecialist(id: string, specialistId: string) {
        const referral = await this.referral.findUnique({ where: { id } });

        if (!referral) {
            throw new RpcException({
                status: HttpStatus.NOT_FOUND,
                message: `Derivación con ID ${id} no encontrada`,
            });
        }

        if (referral.specialistId !== specialistId) {
            throw new RpcException({
                status: HttpStatus.FORBIDDEN,
                message: 'Solo el especialista destino de la derivación puede gestionarla',
            });
        }

        if (referral.status !== ReferralStatus.PENDING_CONFIRMATION) {
            throw new RpcException({
                status: HttpStatus.CONFLICT,
                message: `La derivación ya fue gestionada. Estado actual: ${referral.status}`,
            });
        }

        return referral;
    }
}
