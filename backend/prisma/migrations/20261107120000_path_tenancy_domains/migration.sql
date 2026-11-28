-- Path-based tenancy (classora.cygnatrix.com/<slug>) + managed custom domains.
-- Hand-written to PRESERVE data: subdomain is renamed to slug, not dropped/re-added.

-- ── tenants ──────────────────────────────────────────────────────────────
DROP INDEX `tenants_subdomain_key` ON `tenants`;
ALTER TABLE `tenants` RENAME COLUMN `subdomain` TO `slug`;
CREATE UNIQUE INDEX `tenants_slug_key` ON `tenants`(`slug`);

ALTER TABLE `tenants`
    ADD COLUMN `application_json` JSON NULL,
    ADD COLUMN `approved_at` DATETIME(3) NULL,
    ADD COLUMN `approved_by_user_id` CHAR(36) NULL,
    ADD COLUMN `rejection_reason` VARCHAR(500) NULL,
    MODIFY `status` ENUM('pending', 'active', 'rejected', 'suspended', 'archived') NOT NULL DEFAULT 'active';

-- Existing live tenants count as approved.
UPDATE `tenants` SET `approved_at` = `created_at` WHERE `status` = 'active' AND `approved_at` IS NULL;

-- ── tenant_slug_history ──────────────────────────────────────────────────
CREATE TABLE `tenant_slug_history` (
    `id` CHAR(36) NOT NULL,
    `slug` VARCHAR(63) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_slug_history_slug_key`(`slug`),
    INDEX `tenant_slug_history_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `tenant_slug_history` ADD CONSTRAINT `tenant_slug_history_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── tenant_domains ───────────────────────────────────────────────────────
DROP INDEX `tenant_domains_verified_at_idx` ON `tenant_domains`;

ALTER TABLE `tenant_domains`
    ADD COLUMN `status` ENUM('requested', 'verified', 'active', 'failed', 'disabled') NOT NULL DEFAULT 'requested',
    ADD COLUMN `verification_token` VARCHAR(64) NULL,
    ADD COLUMN `verification_name` VARCHAR(253) NULL,
    ADD COLUMN `activated_at` DATETIME(3) NULL,
    ADD COLUMN `consecutive_failures` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `requested_by_user_id` CHAR(36) NULL;

-- Backfill: every row gets its own token and challenge name.
UPDATE `tenant_domains`
SET `verification_token` = REPLACE(UUID(), '-', ''),
    `verification_name`  = CONCAT('_classora-challenge.', `domain`);

-- Already-verified domains keep serving; old platform subdomains are retired
-- (tenants now live at classora.cygnatrix.com/<slug>).
UPDATE `tenant_domains` SET `status` = 'active', `activated_at` = `verified_at` WHERE `verified_at` IS NOT NULL;
UPDATE `tenant_domains` SET `status` = 'disabled', `is_primary` = false WHERE `domain` LIKE '%.classora.in';

ALTER TABLE `tenant_domains`
    MODIFY `verification_token` VARCHAR(64) NOT NULL,
    MODIFY `verification_name` VARCHAR(253) NOT NULL;

CREATE INDEX `tenant_domains_tenant_id_status_idx` ON `tenant_domains`(`tenant_id`, `status`);
CREATE INDEX `tenant_domains_status_last_checked_at_idx` ON `tenant_domains`(`status`, `last_checked_at`);
