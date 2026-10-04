import { Module } from '@nestjs/common';
import { AppointmentsModule } from 'src/appointments/appointments.module';
import { NatsModule } from 'src/transports/nats.module';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

@Module({
    imports: [NatsModule, AppointmentsModule],
    controllers: [ReferralsController],
    providers: [ReferralsService],
})
export class ReferralsModule { }
