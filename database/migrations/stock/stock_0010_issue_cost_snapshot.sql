-- Proje çıkışında FIFO maliyeti hareketin üzerinde kalsın.
-- Eski hareketlerde maliyet yoktur; sonradan ortalama maliyetle doldurulmaz.

ALTER TABLE stock_movements
  ADD COLUMN cost_local DECIMAL(24,6) NULL AFTER notes,
  ADD COLUMN cost_reporting DECIMAL(24,6) NULL AFTER cost_local;
