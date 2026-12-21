-- A key the 接続 screen issues acts as the person who issued it, on every API
-- the Account has, so the key now records who that was. A key issued before
-- this keeps NULL here and acts as the person who has been in the Account
-- longest.
--
-- Adding a nullable column rewrites no row, so no row can fail it.
ALTER TABLE `access_tokens` ADD COLUMN `identity_id` text;
