-- CreateEnum
CREATE TYPE "public"."StaffAlertStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "public"."StaffAlert" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "handoffId" UUID,
    "serviceRequestId" UUID,
    "recipientEmail" TEXT,
    "priority" "public"."HandoffPriority" NOT NULL,
    "status" "public"."StaffAlertStatus" NOT NULL DEFAULT 'PENDING',
    "subject" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StaffAlert_handoffId_key" ON "public"."StaffAlert"("handoffId");

-- CreateIndex
CREATE UNIQUE INDEX "StaffAlert_serviceRequestId_key" ON "public"."StaffAlert"("serviceRequestId");

-- CreateIndex
CREATE INDEX "StaffAlert_status_nextAttemptAt_idx" ON "public"."StaffAlert"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "StaffAlert_hotelId_status_idx" ON "public"."StaffAlert"("hotelId", "status");

-- AddForeignKey
ALTER TABLE "public"."StaffAlert" ADD CONSTRAINT "StaffAlert_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."StaffAlert" ADD CONSTRAINT "StaffAlert_handoffId_fkey" FOREIGN KEY ("handoffId") REFERENCES "public"."Handoff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."StaffAlert" ADD CONSTRAINT "StaffAlert_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "public"."ServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
