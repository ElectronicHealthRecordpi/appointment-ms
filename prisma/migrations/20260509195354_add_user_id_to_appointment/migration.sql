-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "userId" TEXT;

-- CreateIndex
CREATE INDEX "Appointment_userId_idx" ON "Appointment"("userId");
