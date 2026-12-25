-- CreateTable
CREATE TABLE "public"."StaffUser" (
    "id" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'STAFF',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."StaffSession" (
    "id" UUID NOT NULL,
    "staffUserId" UUID NOT NULL,
    "hotelId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."LoginAttempt" (
    "id" UUID NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoginAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StaffUser_email_key" ON "public"."StaffUser"("email");

-- CreateIndex
CREATE INDEX "StaffUser_hotelId_isActive_idx" ON "public"."StaffUser"("hotelId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "StaffSession_tokenHash_key" ON "public"."StaffSession"("tokenHash");

-- CreateIndex
CREATE INDEX "StaffSession_staffUserId_expiresAt_idx" ON "public"."StaffSession"("staffUserId", "expiresAt");

-- CreateIndex
CREATE INDEX "StaffSession_hotelId_expiresAt_idx" ON "public"."StaffSession"("hotelId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "LoginAttempt_scopeKey_key" ON "public"."LoginAttempt"("scopeKey");

-- CreateIndex
CREATE INDEX "LoginAttempt_lockedUntil_idx" ON "public"."LoginAttempt"("lockedUntil");

-- AddForeignKey
ALTER TABLE "public"."StaffUser" ADD CONSTRAINT "StaffUser_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."StaffSession" ADD CONSTRAINT "StaffSession_staffUserId_fkey" FOREIGN KEY ("staffUserId") REFERENCES "public"."StaffUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."StaffSession" ADD CONSTRAINT "StaffSession_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "public"."Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
