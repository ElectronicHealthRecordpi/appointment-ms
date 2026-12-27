import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { AppointmentsService } from './appointments.service';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { RescheduleAppointmentDto } from './dto/reschedule-appointment.dto';
import { UpdateAppointmentDto } from './dto/update-appointment.dto';
import { PaginationDto } from 'src/common/dto/pagination.dto';

@Controller()
export class AppointmentsController {
    constructor(private readonly appointmentsService: AppointmentsService) { }

    @MessagePattern({ cmd: 'create-appointment' })
    create(@Payload() dto: CreateAppointmentDto) {
        return this.appointmentsService.create(dto);
    }

    @MessagePattern({ cmd: 'find-all-appointments' })
    findAll(@Payload() dto: PaginationDto) {
        return this.appointmentsService.findAll(dto);
    }

    @MessagePattern({ cmd: 'find-one-appointment' })
    findOne(@Payload('id') id: string) {
        return this.appointmentsService.findOne(id);
    }

    @MessagePattern({ cmd: 'update-appointment' })
    update(@Payload() data: { id: string } & UpdateAppointmentDto) {
        const { id, ...dto } = data;
        return this.appointmentsService.update(id, dto);
    }

    @MessagePattern({ cmd: 'remove-appointment' })
    remove(@Payload('id') id: string) {
        return this.appointmentsService.remove(id);
    }

    @MessagePattern({ cmd: 'find-appointments-by-patient' })
    findByPatient(@Payload() data: { patientId: string } & PaginationDto) {
        const { patientId, ...pagination } = data;
        return this.appointmentsService.findByPatient(patientId, pagination as PaginationDto);
    }

    @MessagePattern({ cmd: 'find-appointments-by-doctor' })
    findByDoctor(@Payload() data: { doctorId: string } & PaginationDto) {
        const { doctorId, ...pagination } = data;
        return this.appointmentsService.findByDoctor(doctorId, pagination as PaginationDto);
    }

    @MessagePattern({ cmd: 'find-appointments-by-date' })
    findByDate(@Payload() data: { doctorId: string; date: string }) {
        return this.appointmentsService.findByDate(data.doctorId, data.date);
    }

    @MessagePattern({ cmd: 'check-schedule-availability' })
    checkScheduleAvailability(
        @Payload() data: { doctorId: string; scheduleId: string; date: string },
    ) {
        return this.appointmentsService.checkScheduleAvailability(
            data.doctorId,
            data.scheduleId,
            data.date,
        );
    }

    @MessagePattern({ cmd: 'cancel-appointment' })
    cancelAppointment(
        @Payload()
        data: {
            id: string;
            cancelledBy: string;
            reason: string;
            requestingUserId?: string;
            userRole?: string;
        },
    ) {
        return this.appointmentsService.cancelAppointment(
            data.id,
            data.cancelledBy,
            data.reason,
            data.requestingUserId,
            data.userRole,
        );
    }

    @MessagePattern({ cmd: 'confirm-appointment' })
    confirmAppointment(@Payload() data: { id: string; changedBy?: string }) {
        return this.appointmentsService.confirmAppointment(data.id, data.changedBy);
    }

    @MessagePattern({ cmd: 'complete-appointment' })
    completeAppointment(@Payload() data: { id: string; changedBy?: string }) {
        return this.appointmentsService.completeAppointment(data.id, data.changedBy);
    }

    @MessagePattern({ cmd: 'reschedule-appointment' })
    rescheduleAppointment(
        @Payload()
        data: {
            id: string;
            rescheduledBy: string;
            requestingUserId?: string;
            userRole?: string;
        } & RescheduleAppointmentDto,
    ) {
        const { id, rescheduledBy, requestingUserId, userRole, ...dto } = data;
        return this.appointmentsService.rescheduleAppointment(
            id,
            dto,
            rescheduledBy,
            requestingUserId,
            userRole,
        );
    }

    // ── Care relationship (used by chat-ms messaging authorization) ─────────────

    @MessagePattern({ cmd: 'care-relationship.exists' })
    careRelationshipExists(@Payload() data: { patientId: string; doctorId: string }) {
        return this.appointmentsService.careRelationshipExists(data.patientId, data.doctorId);
    }

    @MessagePattern({ cmd: 'care-relationship.contacts' })
    careRelationshipContacts(@Payload() data: { profileId: string; role: 'PATIENT' | 'DOCTOR' }) {
        return this.appointmentsService.careRelationshipContacts(data.profileId, data.role);
    }
}
