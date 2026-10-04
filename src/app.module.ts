import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AppointmentsModule } from './appointments/appointments.module';
import { ReferralsModule } from './referrals/referrals.module';

@Module({
  imports: [ScheduleModule.forRoot(), AppointmentsModule, ReferralsModule],
  controllers: [],
  providers: [],
})
export class AppModule { }
