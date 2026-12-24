-- CreateEnum
CREATE TYPE "public"."ServiceRequestType" AS ENUM ('BOOKING_CHANGE', 'BOOKING_CANCELLATION', 'HOUSEKEEPING', 'WAKE_UP_CALL', 'RESTAURANT_RESERVATION', 'TAXI', 'COMPLAINT');

-- CreateEnum
CREATE TYPE "public"."ServiceRequestStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "public"."BookingStatus" ADD VALUE 'CONFIRMED';

-- AlterTable
ALTER TABLE "public"."Booking" ADD COLUMN     "confirmedAt" TIMESTAMP(3),
ADD COLUMN     "confirmedBy" TEXT;

-- CreateTable
CREATE TABLE "public"."HotelFaq" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "topic" TEXT NOT NULL,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HotelFaq_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."ServiceRequest" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "guestId" UUID,
    "bookingId" UUID,
    "type" "public"."ServiceRequestType" NOT NULL,
    "priority" "public"."HandoffPriority" NOT NULL DEFAULT 'NORMAL',
    "status" "public"."ServiceRequestStatus" NOT NULL DEFAULT 'OPEN',
    "details" TEXT NOT NULL,
    "callerName" TEXT,
    "callerPhone" TEXT,
    "roomNumber" TEXT,
    "requestedFor" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."VerificationAttempt" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VerificationAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HotelFaq_hotelId_isActive_idx" ON "public"."HotelFaq"("hotelId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "HotelFaq_hotelId_topic_key" ON "public"."HotelFaq"("hotelId", "topic");

-- CreateIndex
CREATE INDEX "ServiceRequest_hotelId_type_status_idx" ON "public"."ServiceRequest"("hotelId", "type", "status");

-- CreateIndex
CREATE INDEX "ServiceRequest_hotelId_bookingId_idx" ON "public"."ServiceRequest"("hotelId", "bookingId");

-- CreateIndex
CREATE INDEX "VerificationAttempt_hotelId_lockedUntil_idx" ON "public"."VerificationAttempt"("hotelId", "lockedUntil");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationAttempt_hotelId_scopeKey_key" ON "public"."VerificationAttempt"("hotelId", "scopeKey");

-- AddForeignKey
ALTER TABLE "public"."HotelFaq" ADD CONSTRAINT "HotelFaq_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."ServiceRequest" ADD CONSTRAINT "ServiceRequest_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."ServiceRequest" ADD CONSTRAINT "ServiceRequest_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "public"."Guest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."ServiceRequest" ADD CONSTRAINT "ServiceRequest_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "public"."Booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."VerificationAttempt" ADD CONSTRAINT "VerificationAttempt_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
