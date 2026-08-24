-- Secure Digital Document Transfer Using Digital Signature and Packet-Based Transmission
-- Schema for MySQL 8.
--
-- Based on the four tables in doc.txt, with the additions needed to make the
-- workflow and the reports actually work. Added columns are marked (+).

CREATE DATABASE IF NOT EXISTS secure_doc_transfer
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE secure_doc_transfer;

DROP TABLE IF EXISTS transmission_logs;
DROP TABLE IF EXISTS packets;
DROP TABLE IF EXISTS documents;
DROP TABLE IF EXISTS users;

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id                    INT AUTO_INCREMENT PRIMARY KEY,
  name                  VARCHAR(100) NOT NULL,
  email                 VARCHAR(150) NOT NULL UNIQUE,
  password_hash         VARCHAR(255) NOT NULL,          -- bcrypt
  role                  ENUM('user','admin') NOT NULL DEFAULT 'user',  -- (+) doc.txt has 3 roles, no column
  public_key            TEXT NOT NULL,                  -- RSA-2048 SPKI PEM, readable by anyone
  private_key_encrypted TEXT NOT NULL,                  -- AES-256-GCM: salt:iv:tag:ciphertext
  key_fingerprint       VARCHAR(64) NOT NULL,           -- (+) shown in the UI so keygen is visible
  -- (+) Receive code. A sender addresses a document by typing the code the
  -- recipient reads out, rather than picking a name from a list. It rotates
  -- on every login and can be regenerated on demand, so a stale code stops
  -- working - which is what stops a document going to the wrong person.
  receive_code          VARCHAR(16) NULL UNIQUE,
  receive_code_at       TIMESTAMP NULL,
  created_at            TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- documents
-- ---------------------------------------------------------------------------
CREATE TABLE documents (
  document_id       INT AUTO_INCREMENT PRIMARY KEY,
  sender_id         INT NOT NULL,
  receiver_id       INT NOT NULL,
  document_name     VARCHAR(255) NOT NULL,
  mime_type         VARCHAR(120),                       -- (+) needed to serve the download
  file_size         BIGINT NOT NULL,                    -- (+)
  stored_path       VARCHAR(500) NOT NULL,              -- (+) Multer disk path
  document_hash     CHAR(64) NOT NULL,                  -- SHA-256 of the original file
  digital_signature TEXT NOT NULL,                      -- base64 RSA-PSS signature
  packet_size       INT NOT NULL DEFAULT 1024,          -- (+)
  total_packets     INT NOT NULL DEFAULT 0,             -- (+)
  received_hash     CHAR(64) NULL,                      -- (+) recomputed at the receiver
  status ENUM('pending','signed','fragmented','transmitting','reassembled',
              'verified','tampered','incomplete','failed')             -- (+) was untyped
         NOT NULL DEFAULT 'pending',
  created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_doc_sender   FOREIGN KEY (sender_id)   REFERENCES users(id),
  CONSTRAINT fk_doc_receiver FOREIGN KEY (receiver_id) REFERENCES users(id),
  INDEX idx_doc_sender   (sender_id),
  INDEX idx_doc_receiver (receiver_id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- packets
--
-- No UNIQUE key on (document_id, sequence_number) on purpose: duplicate
-- packets must be storable so they can be detected and reported. Dedup
-- happens in core/reassembler.js, after the checksum check.
-- ---------------------------------------------------------------------------
CREATE TABLE packets (
  packet_id       BIGINT AUTO_INCREMENT PRIMARY KEY,
  document_id     INT NOT NULL,
  packet_number   INT NOT NULL,
  sequence_number INT NOT NULL,
  source_user_id  INT NOT NULL,                         -- (+) doc.txt header field
  dest_user_id    INT NOT NULL,                         -- (+) doc.txt header field
  payload_length  INT NOT NULL,                         -- bytes BEFORE base64
  packet_data     LONGTEXT NOT NULL,                    -- base64 payload (LONGTEXT, not TEXT)
  checksum        CHAR(64) NOT NULL,                    -- SHA-256 of the RAW chunk
  more_fragments  TINYINT(1) NOT NULL DEFAULT 1,        -- (+) mirrors the IPv4 MF flag
  end_flag        TINYINT(1) NOT NULL DEFAULT 0,        -- (+)
  packet_status ENUM('created','sent','in_transit','delivered','lost',
                     'corrupted','duplicate','retransmitted')          -- (+) was untyped
                NOT NULL DEFAULT 'created',
  attempt         TINYINT NOT NULL DEFAULT 1,           -- (+) retransmission round
  timestamp       TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3),   -- when the packet was CREATED
  -- (+) when this copy actually reached the receiver. NULL for packets that
  -- were lost or have not landed yet. Without this the arrival order can only
  -- be inferred from poll batches, which is not a faithful record of the order
  -- packets really turned up in.
  received_at     TIMESTAMP(3) NULL,
  CONSTRAINT fk_packet_doc FOREIGN KEY (document_id)
    REFERENCES documents(document_id) ON DELETE CASCADE,
  INDEX idx_pkt_doc_seq    (document_id, sequence_number),
  INDEX idx_pkt_doc_status (document_id, packet_status)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- transmission_logs
-- ---------------------------------------------------------------------------
CREATE TABLE transmission_logs (
  log_id                INT AUTO_INCREMENT PRIMARY KEY,
  document_id           INT NOT NULL,
  sender_id             INT NOT NULL,
  receiver_id           INT NOT NULL,
  packets_sent          INT NOT NULL DEFAULT 0,
  packets_received      INT NOT NULL DEFAULT 0,
  packets_lost          INT NOT NULL DEFAULT 0,         -- (+) Module 10 needs these
  packets_corrupted     INT NOT NULL DEFAULT 0,         -- (+)
  packets_duplicated    INT NOT NULL DEFAULT 0,         -- (+)
  packets_retransmitted INT NOT NULL DEFAULT 0,         -- (+)
  retransmit_rounds     INT NOT NULL DEFAULT 0,         -- (+)
  conditions_json       TEXT,                           -- (+) the simulation settings used
  verification_status   VARCHAR(40),
  started_at            TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  completed_at          TIMESTAMP NULL,
  CONSTRAINT fk_log_doc FOREIGN KEY (document_id)
    REFERENCES documents(document_id) ON DELETE CASCADE,
  INDEX idx_log_doc (document_id)
) ENGINE=InnoDB;
