-- AlterTable
ALTER TABLE `memberships` ADD COLUMN `contact_phone` VARCHAR(20) NULL;

-- AlterTable
ALTER TABLE `exams` ADD COLUMN `require_fullscreen` BOOLEAN NOT NULL DEFAULT true;

