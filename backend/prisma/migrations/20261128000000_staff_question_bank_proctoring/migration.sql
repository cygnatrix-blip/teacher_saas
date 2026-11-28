-- AlterTable
ALTER TABLE `tenants` ADD COLUMN `kind` ENUM('individual', 'coaching_center') NOT NULL DEFAULT 'individual';

-- AlterTable
ALTER TABLE `memberships` ADD COLUMN `all_batches` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `permissions` JSON NULL,
    ADD COLUMN `title` VARCHAR(60) NULL;

-- AlterTable
ALTER TABLE `exams` ADD COLUMN `block_copy` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `max_away_seconds` INTEGER NULL DEFAULT 5;

-- AlterTable
ALTER TABLE `exam_questions` ADD COLUMN `bank_item_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `exam_attempts` ADD COLUMN `away_since` DATETIME(3) NULL,
    ADD COLUMN `end_reason` ENUM('submitted', 'time_up', 'left_screen', 'closed') NULL,
    ADD COLUMN `total_away_seconds` INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `batch_staff` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `batch_id` CHAR(36) NOT NULL,
    `membership_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `batch_staff_tenant_id_membership_id_idx`(`tenant_id`, `membership_id`),
    UNIQUE INDEX `batch_staff_batch_id_membership_id_key`(`batch_id`, `membership_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `question_bank_items` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `subject` VARCHAR(120) NULL,
    `chapter` VARCHAR(160) NULL,
    `difficulty` ENUM('easy', 'medium', 'hard') NULL,
    `tags` JSON NULL,
    `type` ENUM('single_choice', 'multiple_choice', 'true_false', 'numeric', 'short_text', 'descriptive') NOT NULL,
    `text` TEXT NOT NULL,
    `image_url` VARCHAR(1000) NULL,
    `options` JSON NULL,
    `answer_key` JSON NULL,
    `marks` DECIMAL(6, 2) NOT NULL,
    `negative_marks` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    `explanation` TEXT NULL,
    `status` ENUM('active', 'archived') NOT NULL DEFAULT 'active',
    `created_by_user_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `question_bank_items_tenant_id_status_subject_chapter_idx`(`tenant_id`, `status`, `subject`, `chapter`),
    INDEX `question_bank_items_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `exam_questions_bank_item_id_idx` ON `exam_questions`(`bank_item_id`);

-- AddForeignKey
ALTER TABLE `batch_staff` ADD CONSTRAINT `batch_staff_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `batch_staff` ADD CONSTRAINT `batch_staff_batch_id_fkey` FOREIGN KEY (`batch_id`) REFERENCES `batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `batch_staff` ADD CONSTRAINT `batch_staff_membership_id_fkey` FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `question_bank_items` ADD CONSTRAINT `question_bank_items_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_questions` ADD CONSTRAINT `exam_questions_bank_item_id_fkey` FOREIGN KEY (`bank_item_id`) REFERENCES `question_bank_items`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: why already-finished attempts ended.
UPDATE `exam_attempts` SET `end_reason` = IF(`auto_submitted`, 'time_up', 'submitted') WHERE `status` <> 'in_progress' AND `end_reason` IS NULL;
