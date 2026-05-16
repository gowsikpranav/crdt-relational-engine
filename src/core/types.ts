export type PeerId = string;
export type DatabaseId = string;
export type TableName = string;
export type ColumnName = string;
export type RowId = string;
export type ConstraintName = string;
export type TransactionId = string;
export type HashHex = string;
export type SnapshotId = string;
export type OperationKey = string;
export type TombstoneField = "__tombstone__";
export type OperationField = ColumnName | TombstoneField;

export interface LamportTimestamp {
  readonly counter: number;
  readonly peerId: PeerId;
}

export interface OperationId {
  readonly peerId: PeerId;
  readonly counter: number;
  readonly sequence: number;
}

export type ScalarValue = null | boolean | number | string;

export type ColumnType = "null" | "boolean" | "number" | "string";

export interface ColumnSchema {
  readonly name: ColumnName;
  readonly type: ColumnType;
  readonly nullable: boolean;
}

export interface UniqueConstraintSchema {
  readonly name: ConstraintName;
  readonly table: TableName;
  readonly columns: readonly ColumnName[];
}

export type ForeignKeyAction = "restrict" | "set_null" | "cascade";

export interface ForeignKeySchema {
  readonly name: ConstraintName;
  readonly table: TableName;
  readonly columns: readonly ColumnName[];
  readonly parentTable: TableName;
  readonly parentColumns: readonly ColumnName[];
  readonly onDelete: ForeignKeyAction;
}

export interface TableSchema {
  readonly name: TableName;
  readonly columns: readonly ColumnSchema[];
  readonly primaryKey: readonly ColumnName[];
  readonly unique: readonly UniqueConstraintSchema[];
  readonly foreignKeys: readonly ForeignKeySchema[];
}

export interface DatabaseSchema {
  readonly databaseId: DatabaseId;
  readonly version: number;
  readonly tables: readonly TableSchema[];
}

export interface EngineConfig {
  readonly peerId: PeerId;
  readonly databaseId: DatabaseId;
  readonly metadataBudgetBytes?: number;
  readonly snapshotEveryOps?: number;
  readonly knownPeers?: readonly PeerId[];
}

export type OperationKind =
  | "set_cell"
  | "delete_row"
  | "schema"
  | "constraint_decision";

export type CRDTOperationType = "set" | "delete";

export type TombstoneReason =
  | "user_delete"
  | "unique_conflict"
  | "fk_cascade"
  | "compacted";

export interface Tombstone {
  readonly deleted: true;
  readonly table: TableName;
  readonly rowId: RowId;
  readonly op_id?: OperationKey;
  readonly timestamp: LamportTimestamp;
  readonly deleted_ts: LamportTimestamp;
  readonly operationId: OperationId;
  readonly reason: TombstoneReason;
  readonly retainedColumns?: readonly ColumnName[];
  readonly metadataHash?: HashHex;
}

export interface CellCRDT {
  readonly column: ColumnName;
  readonly value: ScalarValue;
  readonly timestamp: LamportTimestamp;
  readonly operationId: OperationId;
  readonly valueHash: HashHex;
}

export type RowVisibility =
  | "visible"
  | "deleted"
  | "unique_conflict"
  | "fk_blocked"
  | "derived_hidden";

export interface RowCRDT {
  readonly table: TableName;
  readonly rowId: RowId;
  readonly cells: Readonly<Record<ColumnName, CellCRDT>>;
  readonly tombstone?: Tombstone;
  readonly visibility: RowVisibility;
  readonly createdAt?: LamportTimestamp;
  readonly updatedAt?: LamportTimestamp;
  readonly rowHash: HashHex;
}

export type UniqueConflictPolicy = "lowest_lamport_then_peer_then_row";

export interface UniqueConstraintMetadata {
  readonly name: ConstraintName;
  readonly table: TableName;
  readonly columns: readonly ColumnName[];
  readonly policy: UniqueConflictPolicy;
  readonly keyHash: HashHex;
  readonly winnerRowId?: RowId;
  readonly loserRowIds: readonly RowId[];
  readonly decidedAt?: LamportTimestamp;
  readonly decisionHash?: HashHex;
}

export interface TableCRDT {
  readonly name: TableName;
  readonly schema: TableSchema;
  readonly rows: Readonly<Record<RowId, RowCRDT>>;
  readonly uniqueConstraints: readonly UniqueConstraintMetadata[];
  readonly tableHash: HashHex;
}

export interface SetCellOperationPayload {
  readonly table: TableName;
  readonly rowId: RowId;
  readonly column: ColumnName;
  readonly value: ScalarValue;
}

export interface DeleteRowOperationPayload {
  readonly table: TableName;
  readonly rowId: RowId;
  readonly reason: TombstoneReason;
}

export interface SchemaOperationPayload {
  readonly schema: DatabaseSchema;
}

export interface ConstraintDecisionOperationPayload {
  readonly unique?: readonly UniqueConstraintMetadata[];
}

export type OperationPayload =
  | SetCellOperationPayload
  | DeleteRowOperationPayload
  | SchemaOperationPayload
  | ConstraintDecisionOperationPayload;

export interface Operation {
  readonly op_id: OperationKey;
  readonly type: CRDTOperationType;
  readonly table: TableName;
  readonly pk: RowId;
  readonly field: OperationField;
  readonly value: ScalarValue;
  readonly ts: LamportTimestamp;
  readonly peer_id: PeerId;
}

export interface OperationEnvelope<TKind extends OperationKind, TPayload> {
  readonly id: OperationId;
  readonly kind: TKind;
  readonly lamport: LamportTimestamp;
  readonly peerId: PeerId;
  readonly transactionId?: TransactionId;
  readonly schemaVersion: number;
  readonly payload: TPayload;
  readonly payloadHash: HashHex;
}

export type AnyOperationEnvelope = OperationEnvelope<OperationKind, unknown>;

export interface PeerState {
  readonly peerId: PeerId;
  readonly databaseId: DatabaseId;
  readonly lastSeen?: LamportTimestamp;
  readonly clock: LamportTimestamp;
  readonly knownCursors: Readonly<Record<PeerId, LamportTimestamp>>;
  readonly acknowledgedOperations: readonly OperationId[];
  readonly lowWatermark?: LamportTimestamp;
  readonly snapshotHash?: HashHex;
}

export interface SyncRange {
  readonly peerId: PeerId;
  readonly from?: LamportTimestamp;
  readonly to?: LamportTimestamp;
  readonly hash?: HashHex;
}

export interface SyncHelloMessage {
  readonly type: "hello";
  readonly from: PeerId;
  readonly databaseId: DatabaseId;
  readonly schemaHash: HashHex;
  readonly peerState: PeerState;
}

export interface SyncSummaryMessage {
  readonly type: "summary";
  readonly from: PeerId;
  readonly ranges: readonly SyncRange[];
  readonly snapshotHash?: HashHex;
  readonly lowWatermark?: LamportTimestamp;
}

export interface SyncRequestMessage {
  readonly type: "request";
  readonly from: PeerId;
  readonly ranges: readonly SyncRange[];
  readonly snapshotId?: SnapshotId;
}

export interface SyncOperationsMessage {
  readonly type: "operations";
  readonly from: PeerId;
  readonly operations: readonly AnyOperationEnvelope[];
  readonly batchHash: HashHex;
}

export interface SyncSnapshotMessage {
  readonly type: "snapshot";
  readonly from: PeerId;
  readonly snapshotId: SnapshotId;
  readonly snapshotHash: HashHex;
  readonly chunkIndex: number;
  readonly chunkCount: number;
  readonly chunkHash: HashHex;
  readonly bytes: Uint8Array;
}

export interface SyncAckMessage {
  readonly type: "ack";
  readonly from: PeerId;
  readonly acknowledged: readonly OperationId[];
  readonly peerState: PeerState;
}

export interface SyncDoneMessage {
  readonly type: "done";
  readonly from: PeerId;
  readonly snapshotHash: HashHex;
}

export type SyncMessage =
  | SyncHelloMessage
  | SyncSummaryMessage
  | SyncRequestMessage
  | SyncOperationsMessage
  | SyncSnapshotMessage
  | SyncAckMessage
  | SyncDoneMessage;
