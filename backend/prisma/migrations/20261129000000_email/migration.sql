-- CreateTable
CREATE TABLE `email_outbox` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NULL,
    `transport` ENUM('platform', 'tenant') NOT NULL,
    `to_email` VARCHAR(191) NOT NULL,
    `to_name` VARCHAR(120) NULL,
    `subject` VARCHAR(200) NOT NULL,
    `html` MEDIUMTEXT NOT NULL,
    `text` TEXT NOT NULL,
    `template` VARCHAR(60) NOT NULL,
    `dedupe_key` VARCHAR(191) NULL,
    `status` ENUM('queued', 'sending', 'sent', 'failed', 'skipped') NOT NULL DEFAULT 'queued',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `next_attempt_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_error` VARCHAR(500) NULL,
    `provider_ref` VARCHAR(191) NULL,
    `sent_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `email_outbox_dedupe_key_key`(`dedupe_key`),
    INDEX `email_outbox_status_next_attempt_at_idx`(`status`, `next_attempt_at`),
    INDEX `email_outbox_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_email_settings` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `host` VARCHAR(253) NOT NULL,
    `port` INTEGER NOT NULL,
    `secure` BOOLEAN NOT NULL,
    `username` VARCHAR(191) NOT NULL,
    `password_enc` TEXT NOT NULL,
    `from_name` VARCHAR(120) NOT NULL,
    `from_email` VARCHAR(191) NOT NULL,
    `reply_to` VARCHAR(191) NULL,
    `last_test_at` DATETIME(3) NULL,
    `last_test_ok` BOOLEAN NULL,
    `last_error` VARCHAR(500) NULL,
    `updated_by_user_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_email_settings_tenant_id_key`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `tenant_email_settings` ADD CONSTRAINT `tenant_email_settings_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

