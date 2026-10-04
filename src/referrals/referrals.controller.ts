import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { PaginationDto } from 'src/common/dto/pagination.dto';
import { CreateReferralDto } from './dto/create-referral.dto';
import { ReferralsService } from './referrals.service';

@Controller()
export class ReferralsController {
    constructor(private readonly referralsService: ReferralsService) { }

    @MessagePattern({ cmd: 'create-referral' })
    create(@Payload() dto: CreateReferralDto) {
        return this.referralsService.create(dto);
    }

    @MessagePattern({ cmd: 'confirm-referral' })
    confirm(@Payload() data: { id: string; specialistId: string }) {
        return this.referralsService.confirm(data.id, data.specialistId);
    }

    @MessagePattern({ cmd: 'reject-referral' })
    reject(@Payload() data: { id: string; specialistId: string; reason?: string }) {
        return this.referralsService.reject(data.id, data.specialistId, data.reason);
    }

    @MessagePattern({ cmd: 'find-one-referral' })
    findOne(@Payload('id') id: string) {
        return this.referralsService.findOne(id);
    }

    @MessagePattern({ cmd: 'find-referrals-by-patient' })
    findByPatient(@Payload() data: { patientId: string } & PaginationDto) {
        const { patientId, ...pagination } = data;
        return this.referralsService.findByPatient(patientId, pagination as PaginationDto);
    }

    @MessagePattern({ cmd: 'find-referrals-by-specialist' })
    findBySpecialist(@Payload() data: { specialistId: string } & PaginationDto) {
        const { specialistId, ...pagination } = data;
        return this.referralsService.findBySpecialist(specialistId, pagination as PaginationDto);
    }
}
