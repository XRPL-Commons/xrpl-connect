/**
 * @xrpl-connect/core
 * Framework-agnostic wallet connection toolkit for XRPL
 */

// Main exports
export { WalletManager } from './wallet-manager';

// Types
export type {
  WalletAdapter,
  WalletLoginMethod,
  WalletAuthField,
  WalletAuthPrompt,
  WalletTransactionReview,
  WalletTransactionReviewDetail,
  WalletId,
  WalletIdentifier,
  WalletManagerOptions,
  AccountInfo,
  NetworkInfo,
  StandardNetworkId,
  NetworkConfig,
  SubmittableTransaction,
  Transaction,
  SignedTransaction,
  SignedMessage,
  ManagedSignedTransaction,
  ManagedSignedMessage,
  SubmittedTransaction,
  ConnectOptions,
  ConnectOptionsFor,
  WalletConnectionOptionsById,
  ReconnectOptions,
  WalletEvent,
  WalletEventMap,
  WalletAdapterEvent,
  StorageAdapter,
  StoredState,
  PendingConnection,
  LoggerOptions,
  LoggerInstance,
  LogLevel,
  SupportsPreInitialize,
  SupportsDeepLink,
  SupportsFetchAccount,
  WalletCapabilities,
  SupportsReconnectOptions,
  SupportsPendingConnection,
} from './types';

export {
  STANDARD_WALLET_IDS,
  STANDARD_NETWORKS,
  isStandardNetworkId,
  WalletErrorCode,
  WalletErrorCategory,
  supportsPreInitialize,
  supportsDeepLink,
  supportsFetchAccount,
  adapterSupports,
  CAPABILITY_DEFAULTS,
  supportsReconnectOptions,
  supportsPendingConnection,
  getMissingAdapterConfiguration,
  isAdapterConfigured,
} from './types';

// Errors
export {
  WalletError,
  type WalletErrorReason,
  createWalletError,
  isWalletError,
  getErrorMessage,
  getWalletErrorCategory,
} from './errors';

// Storage
export {
  Storage,
  LocalStorageAdapter,
  MemoryStorageAdapter,
  STORED_STATE_VERSION,
  STATE_MIGRATIONS,
} from './storage';
export type { StorageOptions, StoredStateEnvelope, StoredStateMigration } from './storage';

// Logger
export { Logger, createLogger, configureLogger, isLoggerInstance } from './logger';

// Constants
export { TIME } from './constants';

// Network helpers
export { resolveNetwork } from './network';

// Message helpers
export { decodeMessage } from './message';

// Device detection
export { isMobile } from './device';

// Async helpers
export { withTimeout } from './async';

// Signed transaction verification
export {
  assertSignedTransaction,
  assertRequestedTransaction,
  canonicalizeTransaction,
} from './transaction-verification';
export type {
  SignedTransactionExpectation,
  RequestedTransactionPolicy,
} from './transaction-verification';
