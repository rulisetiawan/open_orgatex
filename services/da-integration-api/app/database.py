from sqlalchemy import create_engine, text
from sqlalchemy.orm import declarative_base, sessionmaker

from .config import DATABASE_URL

is_sqlite = DATABASE_URL.startswith("sqlite")
connect_args = {"check_same_thread": False} if is_sqlite else {}

engine = create_engine(
    DATABASE_URL,
    connect_args=connect_args,
    pool_pre_ping=True,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def ensure_batch_header_columns():
    """Ensure OrgaTEX batch_headers columns exist without breaking existing data."""
    columns = [
        ("color_rgb", "INTEGER"),
        ("redye", "INTEGER DEFAULT 0"),
        ("procedure_no", "VARCHAR(255)"),
        ("fabric_length", "NUMERIC(10, 2) DEFAULT 200.0"),
        ("import_state", "INTEGER DEFAULT 0"),
        ("note1", "TEXT"),
        ("type_of_procedure_no", "INTEGER DEFAULT 1"),
        ("process_type_1", "INTEGER DEFAULT 1"),
        ("process_type_2", "INTEGER DEFAULT 1"),
        ("parameters_json", "TEXT"),
    ]
    with engine.begin() as conn:
        for col_name, col_type in columns:
            try:
                if is_sqlite:
                    conn.execute(text(f"ALTER TABLE batch_headers ADD COLUMN {col_name} {col_type}"))
                else:
                    conn.execute(text(f"ALTER TABLE batch_headers ADD COLUMN IF NOT EXISTS {col_name} {col_type}"))
            except Exception:
                # Column already exists (SQLite raises OperationalError on duplicate column)
                pass
