ALTER TABLE `Product`
  ADD COLUMN `fileUploadedAt` DATETIME(3) NULL;

CREATE INDEX `Product_teamId_fileUploadedAt_idx`
  ON `Product`(`teamId`, `fileUploadedAt`);

UPDATE `Product`
SET `fileUploadedAt` = `updatedAt`
WHERE `fileUploadedById` IS NOT NULL
  AND JSON_LENGTH(`images`) > 0;
