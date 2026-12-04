-- AlterTable
ALTER TABLE `stored_files` MODIFY `purpose` ENUM('material', 'branding', 'document', 'question') NOT NULL;

