CREATE TYPE "PaymentStatus" AS ENUM ('UNDER_REVIEW', 'APPROVED', 'REJECTED');

ALTER TABLE "RestaurantSettings"
  ADD COLUMN "paymentBankName" TEXT,
  ADD COLUMN "paymentAccountName" TEXT,
  ADD COLUMN "paymentAccountNumber" TEXT;

ALTER TABLE "Order"
  ADD COLUMN "paymentStatus" "PaymentStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "paymentProofUrl" TEXT,
  ADD COLUMN "paymentReviewNote" TEXT,
  ADD COLUMN "paymentReviewedAt" TIMESTAMP(3);
