import type {
  ManagedSignedMessage,
  ManagedSignedTransaction,
  SubmittedTransaction,
  SubmittableTransaction,
} from '@xrpl-connect/core';
import { useXrplConnectContext } from './context';

export { createXrplConnect } from './context';
export { WalletConnector } from './WalletConnector';
export type { WalletConnectorElement, XrplConnectConfig, XrplConnectContextValue } from './context';
export type { WalletConnectorOpenOptions } from 'xrpl-connect';
export type { SocialLogin } from 'xrpl-connect';
export type { WalletConnectorTheme } from './WalletConnector';

export {
  WalletError,
  WalletErrorCode,
  WalletErrorCategory,
  isWalletError,
} from '@xrpl-connect/core';

export function useWallet() {
  const { manager, connected, account, network, connecting, error, connect, disconnect } =
    useXrplConnectContext();
  return { manager, connected, account, network, connecting, error, connect, disconnect };
}

export function useSigner() {
  const { manager } = useXrplConnectContext();
  return {
    sign: (transaction: SubmittableTransaction): Promise<ManagedSignedTransaction> =>
      manager.sign(transaction),
    signAndSubmit: (transaction: SubmittableTransaction): Promise<SubmittedTransaction> =>
      manager.signAndSubmit(transaction),
    signMessage: (message: string | Uint8Array): Promise<ManagedSignedMessage> =>
      manager.signMessage(message),
  };
}

export function useWalletModal() {
  const { ready, openModal, openAndWaitModal, closeModal } = useXrplConnectContext();
  return { ready, open: openModal, openAndWait: openAndWaitModal, close: closeModal };
}
