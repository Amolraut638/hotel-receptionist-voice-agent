-- CreateEnum
CREATE TYPE "public"."QuoteStatus" AS ENUM ('ACTIVE', 'USED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "public"."BookingStatus" AS ENUM ('REQUESTED', 'CHANGE_REQUESTED', 'CANCELLATION_REQUESTED', 'CANCELLED', 'STAFF_REVIEW');

-- CreateEnum
CREATE TYPE "public"."HandoffPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "public"."HandoffStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED');

-- CreateTable
CREATE TABLE "public"."Hotel" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "checkInTime" TEXT NOT NULL,
    "checkOutTime" TEXT NOT NULL,
    "apiKeyHash" TEXT NOT NULL,
    "alertEmail" TEXT,
    "taxEnabled" BOOLEAN NOT NULL DEFAULT false,
    "taxLabel" TEXT,
    "taxRateBps" INTEGER,
    "taxInclusive" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Hotel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."RoomType" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "baseRatePaise" INTEGER NOT NULL,
    "floorRatePaise" INTEGER NOT NULL,
    "bargainStepPaise" INTEGER NOT NULL,
    "totalRooms" INTEGER NOT NULL,
    "maxGuests" INTEGER NOT NULL,
    "breakfastIncluded" BOOLEAN NOT NULL DEFAULT true,
    "maxGroupRooms" INTEGER NOT NULL DEFAULT 5,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoomType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."RoomDailyInventory" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "roomTypeId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "totalRooms" INTEGER NOT NULL,
    "bookedRooms" INTEGER NOT NULL DEFAULT 0,
    "ratePaise" INTEGER NOT NULL,
    "floorRatePaise" INTEGER NOT NULL,
    "stepPaise" INTEGER NOT NULL,
    "isClosed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoomDailyInventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."Guest" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Guest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."Quote" (
    "id" UUID NOT NULL,
    "quoteCode" TEXT NOT NULL,
    "hotelId" UUID NOT NULL,
    "roomTypeId" UUID NOT NULL,
    "checkInDate" DATE NOT NULL,
    "nights" INTEGER NOT NULL,
    "guestsCount" INTEGER NOT NULL,
    "roomsCount" INTEGER NOT NULL,
    "quotedRatePaise" INTEGER NOT NULL,
    "totalBeforeTaxPaise" INTEGER NOT NULL,
    "taxPaise" INTEGER NOT NULL DEFAULT 0,
    "totalAmountPaise" INTEGER NOT NULL,
    "bargainCount" INTEGER NOT NULL DEFAULT 0,
    "isFinalRate" BOOLEAN NOT NULL DEFAULT false,
    "status" "public"."QuoteStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."Booking" (
    "id" UUID NOT NULL,
    "bookingRef" TEXT NOT NULL,
    "hotelId" UUID NOT NULL,
    "guestId" UUID NOT NULL,
    "quoteId" UUID,
    "roomTypeId" UUID NOT NULL,
    "checkInDate" DATE NOT NULL,
    "checkOutDate" DATE NOT NULL,
    "nights" INTEGER NOT NULL,
    "guestsCount" INTEGER NOT NULL,
    "roomsCount" INTEGER NOT NULL,
    "ratePerNightPaise" INTEGER NOT NULL,
    "totalBeforeTaxPaise" INTEGER NOT NULL,
    "taxPaise" INTEGER NOT NULL DEFAULT 0,
    "totalAmountPaise" INTEGER NOT NULL,
    "status" "public"."BookingStatus" NOT NULL DEFAULT 'REQUESTED',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."Handoff" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "guestId" UUID,
    "bookingId" UUID,
    "category" TEXT NOT NULL,
    "priority" "public"."HandoffPriority" NOT NULL DEFAULT 'NORMAL',
    "status" "public"."HandoffStatus" NOT NULL DEFAULT 'OPEN',
    "details" TEXT NOT NULL,
    "callerName" TEXT,
    "callerPhone" TEXT,
    "roomNumber" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Handoff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Hotel_slug_key" ON "public"."Hotel"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Hotel_apiKeyHash_key" ON "public"."Hotel"("apiKeyHash");

-- CreateIndex
CREATE INDEX "RoomType_hotelId_idx" ON "public"."RoomType"("hotelId");

-- CreateIndex
CREATE UNIQUE INDEX "RoomType_hotelId_code_key" ON "public"."RoomType"("hotelId", "code");

-- CreateIndex
CREATE INDEX "RoomDailyInventory_hotelId_date_idx" ON "public"."RoomDailyInventory"("hotelId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "RoomDailyInventory_roomTypeId_date_key" ON "public"."RoomDailyInventory"("roomTypeId", "date");

-- CreateIndex
CREATE INDEX "Guest_hotelId_idx" ON "public"."Guest"("hotelId");

-- CreateIndex
CREATE UNIQUE INDEX "Guest_hotelId_phone_key" ON "public"."Guest"("hotelId", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "Quote_quoteCode_key" ON "public"."Quote"("quoteCode");

-- CreateIndex
CREATE INDEX "Quote_hotelId_status_idx" ON "public"."Quote"("hotelId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Booking_bookingRef_key" ON "public"."Booking"("bookingRef");

-- CreateIndex
CREATE UNIQUE INDEX "Booking_quoteId_key" ON "public"."Booking"("quoteId");

-- CreateIndex
CREATE INDEX "Booking_hotelId_bookingRef_idx" ON "public"."Booking"("hotelId", "bookingRef");

-- CreateIndex
CREATE INDEX "Booking_hotelId_guestId_idx" ON "public"."Booking"("hotelId", "guestId");

-- CreateIndex
CREATE INDEX "Handoff_hotelId_status_priority_idx" ON "public"."Handoff"("hotelId", "status", "priority");

-- AddForeignKey
ALTER TABLE "public"."RoomType" ADD CONSTRAINT "RoomType_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."RoomDailyInventory" ADD CONSTRAINT "RoomDailyInventory_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."RoomDailyInventory" ADD CONSTRAINT "RoomDailyInventory_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "public"."RoomType"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Guest" ADD CONSTRAINT "Guest_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Quote" ADD CONSTRAINT "Quote_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Quote" ADD CONSTRAINT "Quote_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "public"."RoomType"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Booking" ADD CONSTRAINT "Booking_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Booking" ADD CONSTRAINT "Booking_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "public"."Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Booking" ADD CONSTRAINT "Booking_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "public"."Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Booking" ADD CONSTRAINT "Booking_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "public"."RoomType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Handoff" ADD CONSTRAINT "Handoff_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Handoff" ADD CONSTRAINT "Handoff_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "public"."Guest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Handoff" ADD CONSTRAINT "Handoff_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "public"."Booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;
