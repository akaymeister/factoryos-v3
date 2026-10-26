-- Stok çıkışının kalıcı işlem anahtarı.
-- Anahtarsız çağrılar bu tabloya yazılmaz. Anahtar ve stok hareketi aynı işlemde durur.

CREATE TABLE stock_out_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  http_status SMALLINT NOT NULL DEFAULT 0,
  response_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_out_requests_user_key (user_id, idempotency_key),
  CONSTRAINT fk_stock_out_requests_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
