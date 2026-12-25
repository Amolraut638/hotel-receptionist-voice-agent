-- AlterTable
ALTER TABLE "public"."Hotel" ADD COLUMN "bolnaAgentId" TEXT;

-- CreateTable
CREATE TABLE "public"."CallTranscript" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "bolnaCallId" TEXT NOT NULL,
    "bolnaAgentId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "callTime" TIMESTAMP(3) NOT NULL,
    "durationSeconds" INTEGER,
    "transcript" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CallTranscript_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Hotel_bolnaAgentId_key" ON "public"."Hotel"("bolnaAgentId");

-- CreateIndex
CREATE UNIQUE INDEX "CallTranscript_bolnaCallId_key" ON "public"."CallTranscript"("bolnaCallId");

-- CreateIndex
CREATE INDEX "CallTranscript_hotelId_callTime_idx" ON "public"."CallTranscript"("hotelId", "callTime" DESC);

-- AddForeignKey
ALTER TABLE "public"."CallTranscript" ADD CONSTRAINT "CallTranscript_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
