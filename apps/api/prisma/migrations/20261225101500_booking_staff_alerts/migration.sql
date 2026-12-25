-- AlterTable
ALTER TABLE "public"."StaffAlert" ADD COLUMN "bookingId" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "StaffAlert_bookingId_key" ON "public"."StaffAlert"("bookingId");

-- AddForeignKey
ALTER TABLE "public"."StaffAlert" ADD CONSTRAINT "StaffAlert_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "public"."Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
