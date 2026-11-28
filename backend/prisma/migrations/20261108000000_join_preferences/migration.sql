-- AlterTable
ALTER TABLE `memberships` ADD COLUMN `join_note` VARCHAR(500) NULL,
    ADD COLUMN `requested_batch_id` CHAR(36) NULL;

-- AddForeignKey
ALTER TABLE `memberships` ADD CONSTRAINT `memberships_requested_batch_id_fkey` FOREIGN KEY (`requested_batch_id`) REFERENCES `batches`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

