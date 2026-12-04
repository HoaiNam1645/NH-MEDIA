ALTER TABLE `Product`
  ADD COLUMN `fileUploadedById` VARCHAR(191) NULL;

CREATE INDEX `Product_teamId_fileUploadedById_idx`
  ON `Product`(`teamId`, `fileUploadedById`);

UPDATE `Product`
SET `fileUploadedById` = `createdById`
WHERE `createdById` IS NOT NULL
  AND JSON_LENGTH(`images`) > 0;
