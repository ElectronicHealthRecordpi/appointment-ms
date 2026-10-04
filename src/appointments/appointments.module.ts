import { Module } from '@nestjs/common';
import { AppointmentRemindersService } from './appointment-reminders.service';
import { AppointmentsController } from './appointments.controller';
import { AppointmentsService } from './appointments.service';
import { NatsModule } from 'src/transports/nats.module';

@Module({
    imports: [NatsModule],
    controllers: [AppointmentsController],
    providers: [AppointmentsService, AppointmentRemindersService],
    exports: [AppointmentsService],
})
export class AppointmentsModule { }
