from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.sql import func

from .database import Base


class Machine(Base):
    __tablename__ = "machines"

    machine_no = Column(String(50), primary_key=True)
    orgatex_id = Column(String(50), nullable=True, index=True)
    display_name = Column(String(100), nullable=True)
    ip_address = Column(String(50), nullable=False)
    tcp_port = Column(Integer, default=50000)
    ftp_port = Column(Integer, default=21)
    controller_type = Column(String(50), nullable=True)
    os_family = Column(String(20), nullable=True)
    group_name = Column(String(100), nullable=True)
    capacity_kg = Column(Numeric(10, 2), default=350.0)
    default_liquor_ratio = Column(Numeric(5, 2), default=8.0)
    share_folder_path = Column(String(255), nullable=True)
    status = Column(String(30), default="OFFLINE")
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class ProgramHeader(Base):
    __tablename__ = "program_headers"

    program_no = Column(Integer, primary_key=True)
    program_name = Column(String(255), nullable=False)
    fabric_type = Column(String(50), nullable=True)


class ProgramComponent(Base):
    __tablename__ = "program_components"

    id = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    level = Column(Integer, nullable=False)
    number = Column(String(50), nullable=True)
    name = Column(String(255), nullable=False)


class BatchHeader(Base):
    __tablename__ = "batch_headers"

    id = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    batch_ref_no = Column(String(50), unique=True, nullable=False)
    batch_no = Column(String(100), nullable=True)
    machine_no = Column(String(50), ForeignKey("machines.machine_no"), nullable=False)
    program_no = Column(Integer, default=1)
    recipe_id = Column(BigInteger, nullable=True)
    recipe_name = Column(String(255), nullable=True)
    customer = Column(String(150), nullable=True)
    article = Column(String(255), nullable=True)
    color_code = Column(String(100), nullable=True)
    color_name = Column(String(100), nullable=True)
    color_rgb = Column(Integer, nullable=True)
    redye = Column(Integer, default=0)
    procedure_no = Column(String(255), nullable=True)
    fabric_weight_kg = Column(Numeric(12, 2), default=350.0)
    liquor_ratio = Column(Numeric(5, 2), default=8.0)
    total_water_l = Column(Numeric(12, 2), nullable=True)
    fabric_length = Column(Numeric(10, 2), default=200.0)
    import_state = Column(Integer, default=0)
    note1 = Column(Text, nullable=True)
    type_of_procedure_no = Column(Integer, default=1)
    process_type_1 = Column(Integer, default=1)
    process_type_2 = Column(Integer, default=1)
    parameters_json = Column(Text, nullable=True)
    status = Column(String(30), default="QUEUED")
    position = Column(Integer, default=1)
    planned_start_time = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class MachineQueue(Base):
    __tablename__ = "machine_queues"

    id = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    machine_no = Column(String(50), ForeignKey("machines.machine_no"), nullable=False, index=True)
    batch_ref_no = Column(String(50), nullable=False, index=True)
    batch_no = Column(String(100), nullable=True)
    program_no = Column(Integer, default=1)
    recipe_name = Column(String(255), nullable=True)
    customer = Column(String(150), nullable=True)
    article = Column(String(255), nullable=True)
    color_code = Column(String(100), nullable=True)
    color_name = Column(String(100), nullable=True)
    fabric_weight_kg = Column(Numeric(12, 2), default=350.0)
    liquor_ratio = Column(Numeric(5, 2), default=8.0)
    total_water_l = Column(Numeric(12, 2), nullable=True)
    position = Column(Integer, default=1, nullable=False)
    status = Column(String(30), default="QUEUED")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("machine_no", "batch_ref_no", name="uq_machine_batch_queue"),
    )
