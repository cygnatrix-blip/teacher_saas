-- AlterTable
ALTER TABLE `notification_logs` ADD COLUMN `error` VARCHAR(300) NULL,
    ADD COLUMN `ref_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `tenant_domains` ADD COLUMN `check_error` VARCHAR(300) NULL,
    ADD COLUMN `last_checked_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `tenants` ADD COLUMN `settings_json` JSON NULL;

-- CreateTable
CREATE TABLE `payment_orders` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `created_by_user_id` CHAR(36) NOT NULL,
    `amount` INTEGER NOT NULL,
    `gateway_order_id` VARCHAR(64) NOT NULL,
    `status` ENUM('created', 'paid', 'failed') NOT NULL DEFAULT 'created',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `payment_orders_gateway_order_id_key`(`gateway_order_id`),
    INDEX `payment_orders_tenant_id_invoice_id_idx`(`tenant_id`, `invoice_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NULL,
    `actor_user_id` CHAR(36) NULL,
    `action` VARCHAR(60) NOT NULL,
    `entity` VARCHAR(40) NOT NULL,
    `entity_id` CHAR(36) NOT NULL,
    `before` JSON NULL,
    `after` JSON NULL,
    `ip` VARCHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `audit_logs_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    INDEX `audit_logs_entity_entity_id_idx`(`entity`, `entity_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `idempotency_keys` (
    `id` CHAR(36) NOT NULL,
    `scope` VARCHAR(100) NOT NULL,
    `key` VARCHAR(100) NOT NULL,
    `route` VARCHAR(120) NOT NULL,
    `request_hash` CHAR(64) NOT NULL,
    `response_status` INTEGER NULL,
    `response_body` JSON NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `idempotency_keys_expires_at_idx`(`expires_at`),
    UNIQUE INDEX `idempotency_keys_scope_key_key`(`scope`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_plans` (
    `id` CHAR(36) NOT NULL,
    `code` ENUM('free', 'pro', 'premium') NOT NULL,
    `name` VARCHAR(60) NOT NULL,
    `price_paise` INTEGER NOT NULL,
    `max_students` INTEGER NULL,
    `max_batches` INTEGER NULL,
    `custom_domain` BOOLEAN NOT NULL DEFAULT false,
    `whatsapp_reminders` BOOLEAN NOT NULL DEFAULT false,
    `online_payments` BOOLEAN NOT NULL DEFAULT false,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `platform_plans_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `notification_logs_ref_id_template_idx` ON `notification_logs`(`ref_id`, `template`);

-- CreateIndex
CREATE INDEX `tenant_domains_verified_at_idx` ON `tenant_domains`(`verified_at`);

-- AddForeignKey
ALTER TABLE `payment_orders` ADD CONSTRAINT `payment_orders_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payment_orders` ADD CONSTRAINT `payment_orders_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `fee_invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

