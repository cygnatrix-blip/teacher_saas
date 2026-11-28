-- AlterTable
ALTER TABLE `users` ADD COLUMN `email_verified_at` DATETIME(3) NULL,
    MODIFY `phone` VARCHAR(20) NULL;

-- AlterTable
ALTER TABLE `otp_requests` ADD COLUMN `email` VARCHAR(191) NULL,
    MODIFY `phone` VARCHAR(20) NULL;

-- CreateIndex
CREATE INDEX `otp_requests_email_created_at_idx` ON `otp_requests`(`email`, `created_at`);

