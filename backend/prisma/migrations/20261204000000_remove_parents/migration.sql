-- Parents are no longer part of Classora: remove parent memberships, their links and
-- anything attached to them, then drop the role and the guardianships table.
-- (Parent memberships normally have no rows in the tables below; the deletes are a guard.)

DELETE p FROM `payments` p JOIN `fee_invoices` i ON i.id = p.invoice_id JOIN `memberships` m ON m.id = i.membership_id WHERE m.role = 'parent';
DELETE o FROM `payment_orders` o JOIN `fee_invoices` i ON i.id = o.invoice_id JOIN `memberships` m ON m.id = i.membership_id WHERE m.role = 'parent';
DELETE c FROM `upi_payment_claims` c JOIN `memberships` m ON m.id = c.membership_id WHERE m.role = 'parent';
DELETE i FROM `fee_invoices` i JOIN `memberships` m ON m.id = i.membership_id WHERE m.role = 'parent';
DELETE x FROM `fee_plans` x JOIN `memberships` m ON m.id = x.membership_id WHERE m.role = 'parent';
DELETE x FROM `exam_attempts` x JOIN `memberships` m ON m.id = x.membership_id WHERE m.role = 'parent';
DELETE x FROM `test_marks` x JOIN `memberships` m ON m.id = x.membership_id WHERE m.role = 'parent';
DELETE x FROM `attendance` x JOIN `memberships` m ON m.id = x.membership_id WHERE m.role = 'parent';
DELETE x FROM `batch_students` x JOIN `memberships` m ON m.id = x.membership_id WHERE m.role = 'parent';
DELETE x FROM `batch_staff` x JOIN `memberships` m ON m.id = x.membership_id WHERE m.role = 'parent';
DELETE FROM `memberships` WHERE `role` = 'parent';

-- DropForeignKey
ALTER TABLE `guardianships` DROP FOREIGN KEY `guardianships_parent_user_id_fkey`;
ALTER TABLE `guardianships` DROP FOREIGN KEY `guardianships_student_user_id_fkey`;

-- AlterTable
ALTER TABLE `memberships` MODIFY `role` ENUM('teacher', 'student', 'staff') NOT NULL;

-- DropTable
DROP TABLE `guardianships`;
