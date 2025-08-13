import mysql from 'mysql2/promise';

export async function migrate(conn: mysql.Pool) {
    // Create tables if not exists and apply minimal ALTERs for new columns
    await conn.execute(`
    CREATE TABLE IF NOT EXISTS images (
      id INT AUTO_INCREMENT PRIMARY KEY,
      entity_id VARCHAR(64) NULL,
      file_path VARCHAR(255) NOT NULL,
      original_filename VARCHAR(255) NOT NULL,
      uploaded_at DATETIME NOT NULL,
      category VARCHAR(64) NULL,
      doc_type VARCHAR(32) NULL,
      status VARCHAR(16) DEFAULT 'ready',
      total DECIMAL(12,2) NULL,
      doc_date DATE NULL,
      currency VARCHAR(8) NULL,
      ocr_model VARCHAR(64) NULL,
      extracted_json JSON NULL,
      heuristic_json JSON NULL,
      normalized_json JSON NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    await conn.execute(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id INT AUTO_INCREMENT PRIMARY KEY,
      image_id INT NOT NULL,
      at DATETIME DEFAULT CURRENT_TIMESTAMP,
      actor VARCHAR(64) NOT NULL,
      action VARCHAR(64) NOT NULL,
      diff JSON NULL,
      INDEX idx_audit_image (image_id),
      CONSTRAINT fk_audit_image FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    await conn.execute(`
    CREATE TABLE IF NOT EXISTS export_jobs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      image_id INT NOT NULL,
      target VARCHAR(16) NOT NULL,
      status VARCHAR(16) NOT NULL,
      error TEXT NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      INDEX idx_export_image (image_id),
      CONSTRAINT fk_export_image FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    // Minimal schema adjustments for existing installs
    const [cols]: any = await conn.query("SHOW COLUMNS FROM images");
    const hasStatus = cols.some((c: any) => c.Field === 'status');
    if (!hasStatus) await conn.execute("ALTER TABLE images ADD COLUMN status VARCHAR(16) DEFAULT 'ready' AFTER doc_type");
    const hasNormalized = cols.some((c: any) => c.Field === 'normalized_json');
    if (!hasNormalized) await conn.execute("ALTER TABLE images ADD COLUMN normalized_json JSON NULL");
    const hasOcrModel = cols.some((c: any) => c.Field === 'ocr_model');
    if (!hasOcrModel) await conn.execute("ALTER TABLE images ADD COLUMN ocr_model VARCHAR(64) NULL");
    const hasTotal = cols.some((c: any) => c.Field === 'total');
    if (!hasTotal) await conn.execute("ALTER TABLE images ADD COLUMN total DECIMAL(12,2) NULL AFTER status");
    const hasDocDate = cols.some((c: any) => c.Field === 'doc_date');
    if (!hasDocDate) await conn.execute("ALTER TABLE images ADD COLUMN doc_date DATE NULL AFTER total");
    const hasCurrency = cols.some((c: any) => c.Field === 'currency');
    if (!hasCurrency) await conn.execute("ALTER TABLE images ADD COLUMN currency VARCHAR(8) NULL AFTER doc_date");
    const hasExtracted = cols.some((c: any) => c.Field === 'extracted_json');
    if (!hasExtracted) await conn.execute("ALTER TABLE images ADD COLUMN extracted_json JSON NULL");
    const hasHeuristic = cols.some((c: any) => c.Field === 'heuristic_json');
    if (!hasHeuristic) await conn.execute("ALTER TABLE images ADD COLUMN heuristic_json JSON NULL");
}
