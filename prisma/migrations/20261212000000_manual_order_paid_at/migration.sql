-- Data do pagamento informada nos pedidos manuais (só informativa)
ALTER TABLE `Order` ADD COLUMN `paidAt` DATETIME(3) NULL;
