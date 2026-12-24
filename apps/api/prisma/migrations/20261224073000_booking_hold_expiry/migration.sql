-- AlterEnum
ALTER TYPE "public"."BookingStatus" ADD VALUE 'EXPIRED';

-- AlterTable
ALTER TABLE "public"."Booking" ADD COLUMN     "holdExpiresAt" TIMESTAMP(3),
ADD COLUMN     "holdReleasedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "public"."Hotel" ADD COLUMN     "bookingHoldMinutes" INTEGER NOT NULL DEFAULT 30;

-- CreateIndex
CREATE INDEX "Booking_hotelId_status_holdExpiresAt_idx" ON "public"."Booking"("hotelId", "status", "holdExpiresAt");
