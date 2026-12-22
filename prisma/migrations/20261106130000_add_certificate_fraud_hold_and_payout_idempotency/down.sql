-- Data loss: fraud-hold flags and payout idempotency keys are discarded.
DROP INDEX "payouts_idempotencyKey_key";
ALTER TABLE "payouts" DROP COLUMN "idempotencyKey";
ALTER TABLE "certificates" DROP COLUMN "isFraudHeld";
