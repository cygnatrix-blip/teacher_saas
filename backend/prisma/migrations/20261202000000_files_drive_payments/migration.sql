-- AlterTable
ALTER TABLE `payments` MODIFY `method` ENUM('upi', 'cash', 'razorpay', 'cashfree') NOT NULL;

-- AlterTable
ALTER TABLE `materials` ADD COLUMN `file_id` CHAR(36) NULL,
    MODIFY `file_url` VARCHAR(1000) NULL;

-- AlterTable
ALTER TABLE `payment_orders` ADD COLUMN `provider` VARCHAR(20) NOT NULL DEFAULT 'razorpay';

-- CreateTable
CREATE TABLE `stored_files` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `purpose` ENUM('material', 'branding', 'document') NOT NULL,
    `original_name` VARCHAR(255) NOT NULL,
    `mime_type` VARCHAR(120) NOT NULL,
    `size_bytes` INTEGER NOT NULL,
    `sha256` CHAR(64) NOT NULL,
    `storage_key` VARCHAR(400) NOT NULL,
    `local_deleted_at` DATETIME(3) NULL,
    `drive_account_id` CHAR(36) NULL,
    `drive_file_id` VARCHAR(128) NULL,
    `drive_synced_at` DATETIME(3) NULL,
    `drive_attempts` INTEGER NOT NULL DEFAULT 0,
    `drive_error` VARCHAR(300) NULL,
    `created_by_user_id` CHAR(36) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `stored_files_storage_key_key`(`storage_key`),
    INDEX `stored_files_tenant_id_purpose_created_at_idx`(`tenant_id`, `purpose`, `created_at`),
    INDEX `stored_files_tenant_id_drive_synced_at_idx`(`tenant_id`, `drive_synced_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `file_access_logs` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `file_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NULL,
    `ip` VARCHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `file_access_logs_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    INDEX `file_access_logs_file_id_created_at_idx`(`file_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `drive_accounts` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `google_email` VARCHAR(191) NOT NULL,
    `refresh_token_enc` TEXT NOT NULL,
    `folder_id` VARCHAR(128) NULL,
    `status` ENUM('active', 'reconnect', 'disconnected') NOT NULL DEFAULT 'active',
    `quota_limit_bytes` BIGINT NULL,
    `quota_used_bytes` BIGINT NULL,
    `quota_checked_at` DATETIME(3) NULL,
    `last_error` VARCHAR(300) NULL,
    `connected_by_user_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `drive_accounts_status_idx`(`status`),
    UNIQUE INDEX `drive_accounts_tenant_id_google_email_key`(`tenant_id`, `google_email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_storage_settings` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `keep_server_copy` BOOLEAN NOT NULL DEFAULT true,
    `consent_note` VARCHAR(500) NULL,
    `decided_by_user_id` CHAR(36) NULL,
    `decided_at` DATETIME(3) NULL,
    `restore_requested` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_storage_settings_tenant_id_key`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_settings` (
    `id` CHAR(36) NOT NULL,
    `key` VARCHAR(100) NOT NULL,
    `value` TEXT NULL,
    `value_enc` TEXT NULL,
    `updated_by_user_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `platform_settings_key_key`(`key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_payment_settings` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `provider` ENUM('none', 'razorpay', 'cashfree', 'mock') NOT NULL DEFAULT 'none',
    `razorpay_key_id` VARCHAR(100) NULL,
    `razorpay_key_secret_enc` TEXT NULL,
    `razorpay_webhook_secret_enc` TEXT NULL,
    `cashfree_app_id` VARCHAR(100) NULL,
    `cashfree_secret_enc` TEXT NULL,
    `cashfree_sandbox` BOOLEAN NOT NULL DEFAULT false,
    `upi_enabled` BOOLEAN NOT NULL DEFAULT false,
    `upi_id` VARCHAR(100) NULL,
    `upi_name` VARCHAR(100) NULL,
    `upi_note` VARCHAR(300) NULL,
    `updated_by_user_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_payment_settings_tenant_id_key`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `upi_payment_claims` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `membership_id` CHAR(36) NOT NULL,
    `amount` INTEGER NOT NULL,
    `utr` VARCHAR(22) NOT NULL,
    `status` ENUM('pending', 'confirmed', 'rejected') NOT NULL DEFAULT 'pending',
    `submitted_by_user_id` CHAR(36) NOT NULL,
    `reviewed_by_user_id` CHAR(36) NULL,
    `reviewed_at` DATETIME(3) NULL,
    `reject_reason` VARCHAR(300) NULL,
    `payment_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `upi_payment_claims_tenant_id_status_created_at_idx`(`tenant_id`, `status`, `created_at`),
    INDEX `upi_payment_claims_invoice_id_idx`(`invoice_id`),
    UNIQUE INDEX `upi_payment_claims_tenant_id_utr_key`(`tenant_id`, `utr`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `materials_file_id_idx` ON `materials`(`file_id`);

-- AddForeignKey
ALTER TABLE `materials` ADD CONSTRAINT `materials_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `stored_files`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stored_files` ADD CONSTRAINT `stored_files_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stored_files` ADD CONSTRAINT `stored_files_drive_account_id_fkey` FOREIGN KEY (`drive_account_id`) REFERENCES `drive_accounts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `file_access_logs` ADD CONSTRAINT `file_access_logs_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `file_access_logs` ADD CONSTRAINT `file_access_logs_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `stored_files`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `drive_accounts` ADD CONSTRAINT `drive_accounts_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tenant_storage_settings` ADD CONSTRAINT `tenant_storage_settings_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tenant_payment_settings` ADD CONSTRAINT `tenant_payment_settings_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `upi_payment_claims` ADD CONSTRAINT `upi_payment_claims_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `upi_payment_claims` ADD CONSTRAINT `upi_payment_claims_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `fee_invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `upi_payment_claims` ADD CONSTRAINT `upi_payment_claims_membership_id_fkey` FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

