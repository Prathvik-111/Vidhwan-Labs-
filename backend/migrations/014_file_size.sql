-- Resume uploads follow each pack's own limit (placement: 2 MB). The table-level ceiling is a backstop only.
ALTER TABLE learner_files DROP CONSTRAINT IF EXISTS learner_files_size_bytes_check;
ALTER TABLE learner_files ADD CONSTRAINT learner_files_size_bytes_check CHECK (size_bytes >= 1 AND size_bytes <= 5000000);
