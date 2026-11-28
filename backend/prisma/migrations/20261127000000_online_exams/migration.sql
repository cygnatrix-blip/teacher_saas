-- CreateTable
CREATE TABLE `exams` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `title` VARCHAR(200) NOT NULL,
    `instructions` TEXT NULL,
    `duration_minutes` INTEGER NOT NULL,
    `starts_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NOT NULL,
    `status` ENUM('draft', 'published', 'closed', 'archived') NOT NULL DEFAULT 'draft',
    `shuffle_questions` BOOLEAN NOT NULL DEFAULT false,
    `shuffle_options` BOOLEAN NOT NULL DEFAULT false,
    `max_attempts` INTEGER NOT NULL DEFAULT 1,
    `result_visibility` ENUM('immediate', 'after_close', 'manual') NOT NULL DEFAULT 'after_close',
    `show_answers` BOOLEAN NOT NULL DEFAULT true,
    `pass_percent` INTEGER NULL,
    `total_marks` DECIMAL(8, 2) NOT NULL DEFAULT 0,
    `question_count` INTEGER NOT NULL DEFAULT 0,
    `published_at` DATETIME(3) NULL,
    `closed_at` DATETIME(3) NULL,
    `results_released_at` DATETIME(3) NULL,
    `created_by_user_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `exams_tenant_id_status_starts_at_idx`(`tenant_id`, `status`, `starts_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `exam_batches` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `exam_id` CHAR(36) NOT NULL,
    `batch_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `exam_batches_tenant_id_batch_id_idx`(`tenant_id`, `batch_id`),
    UNIQUE INDEX `exam_batches_exam_id_batch_id_key`(`exam_id`, `batch_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `exam_questions` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `exam_id` CHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,
    `type` ENUM('single_choice', 'multiple_choice', 'true_false', 'numeric', 'short_text', 'descriptive') NOT NULL,
    `text` TEXT NOT NULL,
    `image_url` VARCHAR(1000) NULL,
    `options` JSON NULL,
    `answer_key` JSON NULL,
    `marks` DECIMAL(6, 2) NOT NULL,
    `negative_marks` DECIMAL(6, 2) NOT NULL DEFAULT 0,
    `explanation` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `exam_questions_exam_id_position_idx`(`exam_id`, `position`),
    INDEX `exam_questions_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `exam_attempts` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `exam_id` CHAR(36) NOT NULL,
    `membership_id` CHAR(36) NOT NULL,
    `attempt_no` INTEGER NOT NULL,
    `status` ENUM('in_progress', 'submitted', 'graded') NOT NULL DEFAULT 'in_progress',
    `started_at` DATETIME(3) NOT NULL,
    `deadline_at` DATETIME(3) NOT NULL,
    `submitted_at` DATETIME(3) NULL,
    `auto_submitted` BOOLEAN NOT NULL DEFAULT false,
    `score` DECIMAL(8, 2) NULL,
    `needs_grading` BOOLEAN NOT NULL DEFAULT false,
    `question_order` JSON NOT NULL,
    `option_order` JSON NULL,
    `focus_loss_count` INTEGER NOT NULL DEFAULT 0,
    `ip` VARCHAR(64) NULL,
    `user_agent` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `exam_attempts_tenant_id_membership_id_idx`(`tenant_id`, `membership_id`),
    INDEX `exam_attempts_status_deadline_at_idx`(`status`, `deadline_at`),
    UNIQUE INDEX `exam_attempts_exam_id_membership_id_attempt_no_key`(`exam_id`, `membership_id`, `attempt_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `exam_answers` (
    `id` CHAR(36) NOT NULL,
    `tenant_id` CHAR(36) NOT NULL,
    `attempt_id` CHAR(36) NOT NULL,
    `question_id` CHAR(36) NOT NULL,
    `response` JSON NULL,
    `is_correct` BOOLEAN NULL,
    `marks_awarded` DECIMAL(6, 2) NULL,
    `feedback` VARCHAR(1000) NULL,
    `graded_by_user_id` CHAR(36) NULL,
    `graded_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `exam_answers_tenant_id_question_id_idx`(`tenant_id`, `question_id`),
    UNIQUE INDEX `exam_answers_attempt_id_question_id_key`(`attempt_id`, `question_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `exams` ADD CONSTRAINT `exams_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_batches` ADD CONSTRAINT `exam_batches_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_batches` ADD CONSTRAINT `exam_batches_exam_id_fkey` FOREIGN KEY (`exam_id`) REFERENCES `exams`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_batches` ADD CONSTRAINT `exam_batches_batch_id_fkey` FOREIGN KEY (`batch_id`) REFERENCES `batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_questions` ADD CONSTRAINT `exam_questions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_questions` ADD CONSTRAINT `exam_questions_exam_id_fkey` FOREIGN KEY (`exam_id`) REFERENCES `exams`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_attempts` ADD CONSTRAINT `exam_attempts_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_attempts` ADD CONSTRAINT `exam_attempts_exam_id_fkey` FOREIGN KEY (`exam_id`) REFERENCES `exams`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_attempts` ADD CONSTRAINT `exam_attempts_membership_id_fkey` FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_answers` ADD CONSTRAINT `exam_answers_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_answers` ADD CONSTRAINT `exam_answers_attempt_id_fkey` FOREIGN KEY (`attempt_id`) REFERENCES `exam_attempts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exam_answers` ADD CONSTRAINT `exam_answers_question_id_fkey` FOREIGN KEY (`question_id`) REFERENCES `exam_questions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

