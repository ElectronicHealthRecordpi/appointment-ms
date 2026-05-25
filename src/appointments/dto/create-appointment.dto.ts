import {
    IsDateString,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    MinLength,
} from 'class-validator';

export class CreateAppointmentDto {
    @IsUUID()
    @IsNotEmpty()
    patientId!: string;

    @IsUUID()
    @IsNotEmpty()
    doctorId!: string;

    @IsUUID()
    @IsNotEmpty()
    scheduleId!: string;

    /**
     * ISO 8601 date string for the appointment day (e.g. "2025-06-02T00:00:00.000Z").
     * Must be in the future.
     */
    @IsDateString()
    @IsNotEmpty()
    appointmentDate!: string;

    /**
     * ISO 8601 datetime string for the start time of this appointment slot
     * (e.g. "2025-06-02T09:00:00.000Z"). Must fall within the schedule window.
     */
    @IsDateString()
    @IsNotEmpty()
    startTime!: string;

    /**
     * ISO 8601 datetime string for the end time of this appointment slot
     * (e.g. "2025-06-02T09:30:00.000Z"). Must fall within the schedule window.
     */
    @IsDateString()
    @IsNotEmpty()
    endTime!: string;

    @IsString()
    @IsNotEmpty()
    @MinLength(5)
    reason!: string;
    @IsOptional()
    notes?: string;

    /** Set by the gateway from the JWT — not provided by the client body. */
    @IsUUID()
    @IsOptional()
    userId?: string;
}
