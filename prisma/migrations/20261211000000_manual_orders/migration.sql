-- AlterTable
ALTER TABLE `Order` ADD COLUMN `createdBy` VARCHAR(191) NULL,
    ADD COLUMN `manualDiscount` DOUBLE NOT NULL DEFAULT 0,
    ADD COLUMN `manualRequestId` VARCHAR(191) NULL,
    ADD COLUMN `origin` VARCHAR(191) NOT NULL DEFAULT 'SITE',
    ADD COLUMN `salesChannel` VARCHAR(191) NULL,
    ADD COLUMN `storeCustomerId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `StoreCustomer` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `phone` VARCHAR(191) NULL,
    `phoneDigits` VARCHAR(191) NULL,
    `email` VARCHAR(191) NULL,
    `cpfCnpj` VARCHAR(191) NULL,
    `street` VARCHAR(191) NULL,
    `number` VARCHAR(191) NULL,
    `neighborhood` VARCHAR(191) NULL,
    `city` VARCHAR(191) NULL,
    `state` VARCHAR(191) NULL,
    `zipCode` VARCHAR(191) NULL,
    `notes` TEXT NULL,
    `source` VARCHAR(191) NOT NULL DEFAULT 'MANUAL',
    `createdBy` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `StoreCustomer_name_idx`(`name`),
    INDEX `StoreCustomer_phoneDigits_idx`(`phoneDigits`),
    INDEX `StoreCustomer_email_idx`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ProductCode` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `variantKey` VARCHAR(191) NOT NULL DEFAULT '',
    `attributes` TEXT NOT NULL,
    `type` VARCHAR(191) NOT NULL DEFAULT 'INTERNAL',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ProductCode_code_key`(`code`),
    INDEX `ProductCode_productId_variantKey_idx`(`productId`, `variantKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StockMovement` (
    `id` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `variantKey` VARCHAR(191) NOT NULL DEFAULT '',
    `variantLabel` VARCHAR(191) NULL,
    `quantity` INTEGER NOT NULL,
    `stockBefore` INTEGER NOT NULL,
    `stockAfter` INTEGER NOT NULL,
    `reason` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NULL,
    `createdBy` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `StockMovement_productId_createdAt_idx`(`productId`, `createdAt`),
    UNIQUE INDEX `StockMovement_orderId_productId_variantKey_reason_key`(`orderId`, `productId`, `variantKey`, `reason`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `OrderStatusLog` (
    `id` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `fromStatus` VARCHAR(191) NULL,
    `toStatus` VARCHAR(191) NOT NULL,
    `changedBy` VARCHAR(191) NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `OrderStatusLog_orderId_createdAt_idx`(`orderId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `Order_manualRequestId_key` ON `Order`(`manualRequestId`);

-- CreateIndex
CREATE INDEX `Order_origin_createdAt_idx` ON `Order`(`origin`, `createdAt`);

-- CreateIndex
CREATE INDEX `Order_storeCustomerId_idx` ON `Order`(`storeCustomerId`);

-- AddForeignKey
ALTER TABLE `Order` ADD CONSTRAINT `Order_storeCustomerId_fkey` FOREIGN KEY (`storeCustomerId`) REFERENCES `StoreCustomer`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ProductCode` ADD CONSTRAINT `ProductCode_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StockMovement` ADD CONSTRAINT `StockMovement_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StockMovement` ADD CONSTRAINT `StockMovement_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `OrderStatusLog` ADD CONSTRAINT `OrderStatusLog_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

