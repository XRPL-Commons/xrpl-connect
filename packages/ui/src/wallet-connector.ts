/**
 * XRPL Wallet Connector Web Component
 * A framework-agnostic web component for connecting to XRPL wallets
 */

import type { AccountInfo, WalletAdapter, WalletManager } from '@xrpl-connect/core';
import {
  createLogger,
  getMissingAdapterConfiguration,
  isAdapterConfigured,
  supportsPreInitialize,
  withTimeout,
  TIME,
} from '@xrpl-connect/core';
import QRCodeStyling from 'qr-code-styling';
import {
  WALLET_CONNECTOR_CSS_VARIABLES,
  WALLET_CONNECTOR_PARTS,
  WALLET_CONNECTOR_PORTAL_ATTRIBUTES,
} from './customization';
import { mainStyles } from './styles/main';
import { getSafeImageUrl } from './security';
import {
  SIZES,
  TIMINGS,
  QR_CONFIG,
  DEFAULT_THEME,
  COLOR_ADJUSTMENT,
  ADDRESS_DISPLAY,
  GRADIENT,
} from './constants';
import {
  renderWalletListView,
  renderQRView,
  renderLoadingView,
  renderErrorView,
  renderAccountSelectionView,
  renderAccountModal,
  renderSocialLoginView,
  renderAuthPromptView,
  updateAuthPromptBusy,
  getAuthCodeLength,
  isTransactionReviewPrompt,
  normalizeAuthCodeValue,
} from './views';
import { createWalletImage, replaceViewChildren } from './views/dom';
import { WalletService, EventHandler, type CancelledConnectionAttempt } from './services';
import { renderCaptchaWidget } from './services/Captcha';
import {
  type AccountSelectionData,
  type ErrorData,
  type LedgerAccount,
  type LoadingData,
  type QRCodeData,
  type SocialLogin,
  type WalletAuthPrompt,
  type WalletLoginMethod,
  type WalletConnectorContext,
} from './types';
import { isXamanQRImage, adjustColorBrightness, orderWalletsByMru } from './utils';

/**
 * Logger instance for wallet connector
 */
const logger = createLogger('[WalletConnector]');
const AVAILABILITY_TIMED_OUT = Symbol('availability-timed-out');
interface AvailabilityCheck {
  result: Promise<boolean>;
  timedOut: boolean;
}

const availabilityChecks = new WeakMap<WalletManager, WeakMap<WalletAdapter, AvailabilityCheck>>();

function checkWalletAvailability(
  manager: WalletManager,
  wallet: WalletAdapter,
  retryTimedOut = false
): Promise<boolean> {
  let checks = availabilityChecks.get(manager);
  if (!checks) {
    checks = new WeakMap();
    availabilityChecks.set(manager, checks);
  }
  const pending = checks.get(wallet);
  if (pending && !(retryTimedOut && pending.timedOut)) return pending.result;
  const probe = (async () => {
    try {
      return await wallet.isAvailable();
    } catch (error) {
      logger.warn(`Error checking availability for ${wallet.id}:`, error);
      return false;
    }
  })();
  const check: AvailabilityCheck = {
    timedOut: false,
    result: withTimeout<boolean | typeof AVAILABILITY_TIMED_OUT>(
      () => probe,
      TIME.AVAILABILITY_TIMEOUT,
      AVAILABILITY_TIMED_OUT
    ).then((result) => {
      if (result === AVAILABILITY_TIMED_OUT) {
        check.timedOut = true;
        logger.warn(
          `Timed out checking availability for ${wallet.id} after ${TIME.AVAILABILITY_TIMEOUT}ms`
        );
      }
      return result === true;
    }),
  };
  checks.set(wallet, check);
  // Keep background retries from overlapping a hung SDK probe. Reopening the
  // modal can explicitly retry a timed-out check without trusting its late result.
  void probe.then(() => {
    if (checks.get(wallet) === check) checks.delete(wallet);
  });
  return check.result;
}

function createMainStyleElement(nonce: string | undefined): HTMLStyleElement {
  const style = document.createElement('style');
  if (nonce) style.nonce = nonce;
  style.textContent = mainStyles;
  return style;
}

function setQRCodeSvgRendering(container: ParentNode): void {
  container.querySelector('svg')?.setAttribute('shape-rendering', 'crispEdges');
}

const CAPTCHA_ERRORS = {
  required: 'Complete the CAPTCHA challenge before continuing.',
  expired: 'CAPTCHA expired. Please try again.',
  rejected: 'CAPTCHA could not be verified. Please try again.',
  unavailable: 'CAPTCHA could not be loaded. Please try again.',
} as const;
const CAPTCHA_ERROR_MESSAGES = new Set<string>(Object.values(CAPTCHA_ERRORS));

/** Structural equality for plain descriptor data; other objects compare by identity. */
function isSameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => isSameValue(value, b[index]));
  }
  const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    value !== null &&
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && isSameValue(a[key], b[key]))
  );
}

function areSocialLoginsEqual(
  current: readonly SocialLogin[],
  next: readonly SocialLogin[]
): boolean {
  return (
    current.length === next.length &&
    current.every((login, index) => isSameValue(login, next[index]))
  );
}

/** Options for an awaitable modal connection. */
export interface WalletConnectorOpenOptions {
  /** Select a discovered login method, such as `email` or `google`. */
  loginMethod?: string;
}

/** Public API exposed by the `<xrpl-wallet-connector>` custom element. */
export interface WalletConnectorElementInstance extends HTMLElement {
  socialLogins: readonly SocialLogin[];
  setWalletManager(manager: WalletManager): void;
  open(): Promise<void>;
  openAndWait(options?: WalletConnectorOpenOptions): Promise<AccountInfo>;
  close(): void;
  toggle(): void;
}

declare global {
  interface HTMLElementTagNameMap {
    'xrpl-wallet-connector': WalletConnectorElementInstance;
  }
}

interface ConnectionWaiter {
  resolve(account: AccountInfo): void;
  reject(error: Error): void;
  /** Whether this caller asked openAndWait() for a specific login method. */
  requestedLoginMethod: boolean;
}

interface FocusReturnTarget {
  element: HTMLElement;
  root: Document | ShadowRoot;
  id: string | null;
}

interface DiscoveredSocialLogin {
  login: SocialLogin;
  key: string;
}

interface SocialLoginDiscoveryError {
  adapterId: string;
  adapterName: string;
}

interface AuthPromptState {
  prompt: WalletAuthPrompt;
  walletId: string;
  walletName: string;
  walletIcon?: string;
  values: Record<string, string>;
  busy: boolean;
  error: string | null;
  /** A transaction review cannot be approved until its approval delay passes. */
  approvalLocked: boolean;
}

// Only define the component in browser (guard against SSR)
let WalletConnectorElement: {
  new (): WalletConnectorElementInstance;
  readonly prototype: WalletConnectorElementInstance;
} | null = null;

if (typeof window !== 'undefined' && typeof HTMLElement !== 'undefined') {
  let bodyScrollLockCount = 0;
  let bodyOverflowBeforeFirstLock = '';

  const DERIVED_HOVER_VARIABLES = {
    connectButtonBackground: '--derived-connect-button-hover-background',
    primaryButtonBackground: '--derived-primary-button-hover-background',
    accountAddressColor: '--derived-account-address-button-hover-color',
  } as const;

  class WalletConnectorElementImpl
    extends HTMLElement
    implements WalletConnectorContext, WalletConnectorElementInstance
  {
    public walletManager: WalletManager | null = null;
    public readonly shadow: ShadowRoot;
    private isOpen = false;
    private openGeneration = 0;
    private managerGeneration = 0;
    private preInitializationGeneration = 0;
    private isFirstOpen = true;
    private primaryWalletId: string | null = null;
    private socialLoginInput: readonly SocialLogin[] = [];
    private validatedSocialLogins: readonly SocialLogin[] = [];
    private discoveredSocialLogins: readonly DiscoveredSocialLogin[] = [];
    private socialDiscoveryErrors = new Map<string, SocialLoginDiscoveryError>();
    private socialDiscoveryPending = new Set<string>();
    private socialDiscoveryGeneration = 0;
    private socialDiscoveryController = new AbortController();
    private viewState:
      | 'list'
      | 'social-login'
      | 'auth-prompt'
      | 'qr'
      | 'loading'
      | 'error'
      | 'account-selection' = 'list';
    public qrCodeData: QRCodeData | null = null;
    private loadingData: LoadingData | null = null;
    public errorData: ErrorData | null = null;
    public accountSelectionData: AccountSelectionData | null = null;
    private authPromptData: AuthPromptState | null = null;
    /** The prompt currently in the overlay; `render()` leaves it in place. */
    private renderedAuthPrompt: AuthPromptState | null = null;
    private authCaptchaToken: string | null = null;
    private captchaCleanup: (() => void) | null = null;
    private captchaGeneration = 0;
    private authQrRenderGeneration = 0;
    private reviewApprovalTimer: ReturnType<typeof setTimeout> | null = null;
    private previousModalHeight: number = 0;
    private modalHeightFrame: number | null = null;
    private preGeneratedQRCode: QRCodeStyling | null = null;
    private qrRenderGeneration = 0;
    private preGeneratedURI: string | null = null;
    private preInitializationAdapter: WalletAdapter | null = null;
    private preInitializationManager: WalletManager | null = null;
    private availableWallets: WalletAdapter[] = [];
    // Specified wallets that are NOT installed/available — shown with an
    // "Install" affordance only when the `show-unavailable` attribute is set.
    private unavailableWallets: WalletAdapter[] = [];
    // `${walletId}:${missingFields}` already reported as hidden for missing configuration.
    private readonly reportedUnconfiguredWallets = new Set<string>();
    private walletAvailabilityChecked: boolean = false;
    private walletAvailabilityPromise: Promise<void> | null = null;
    private walletAvailabilityUpdatedAt = -Infinity;
    private walletAvailabilityRetryDelay: number = TIMINGS.WALLET_AVAILABILITY_RETRY;
    private walletAvailabilityFullRefreshAt = -Infinity;
    private walletAvailabilityWallets: WalletAdapter[] | null = null;
    private walletAvailabilityTimer: ReturnType<typeof setTimeout> | null = null;
    private walletAvailabilityGeneration: number = 0;
    private accountModalOpen: boolean = false;
    private accountBalance: string | null = null;
    private overlayPortal: HTMLDivElement | null = null;
    private accountModalPortal: HTMLDivElement | null = null;
    private styleObserver: MutationObserver | null = null;
    private walletDialogOpener: FocusReturnTarget | null = null;
    private accountDialogOpener: FocusReturnTarget | null = null;
    private readonly connectionWaiters = new Set<ConnectionWaiter>();
    private requestedLoginMethod: string | null = null;
    private loginMethodGeneration = 0;
    private loginMethodController: AbortController | null = null;
    private qrRenderTimer: ReturnType<typeof setTimeout> | null = null;
    private bodyScrollLocked = false;
    private walletManagerHandlers: {
      connect: (account: AccountInfo) => void;
      disconnect: () => void;
      accountChanged: () => void;
    } | null = null;

    // Observed attributes
    static get observedAttributes() {
      return ['primary-wallet', 'wallets', 'show-unavailable', 'headless'];
    }

    public get socialLogins(): readonly SocialLogin[] {
      return this.validatedSocialLogins;
    }

    public set socialLogins(value: readonly SocialLogin[]) {
      const next = Array.isArray(value) ? [...value] : [];
      // Framework wrappers re-assign a fresh array on every render; only an
      // actual change may reset discovery or leave the social chooser.
      if (areSocialLoginsEqual(this.socialLoginInput, next)) return;
      this.invalidateSocialDiscovery();
      this.socialLoginInput = next;
      this.refreshSocialLogins();
      this.resetWalletAvailability();
      if (this.viewState === 'social-login') this.viewState = 'list';
      if (this.isConnected || this.isOpen) void this.refreshWalletAvailability();
      if (this.shadow.children.length > 0) this.render();
    }

    /** Whether unavailable wallets are listed with an "Install" link. */
    private get showUnavailable(): boolean {
      return this.hasAttribute('show-unavailable');
    }

    /** Whether the host should provide portals without rendering its launcher. */
    private get headless(): boolean {
      return this.hasAttribute('headless');
    }

    constructor() {
      super();
      this.shadow = this.attachShadow({ mode: 'open' });
    }

    connectedCallback() {
      this.attachWalletManagerHandlers();
      this.render();
      void this.refreshWalletAvailability();

      // Update derived colors on initial load
      requestAnimationFrame(() => this.updateDerivedColors());

      // Observe style attribute changes for CSS variable updates
      this.styleObserver?.disconnect();
      this.styleObserver = new MutationObserver(() => {
        this.updateDerivedColors();
      });

      this.styleObserver.observe(this, {
        attributes: true,
        attributeFilter: ['style'],
      });
    }

    disconnectedCallback() {
      this.cancelAuthPrompt();
      this.invalidateSocialDiscovery();
      const cancelledAttempt = this.cancelPendingConnection();
      this.openGeneration += 1;
      this.managerGeneration += 1;
      this.isOpen = false;
      this.accountModalOpen = false;
      this.invalidateWalletConnectPreInitialization(
        !this.managerOwnsPreInitializationTeardown(cancelledAttempt)
      );
      this.rejectConnectionWaiters(
        new Error('Wallet connector was disconnected before a wallet was connected.')
      );
      this.requestedLoginMethod = null;
      this.cancelLoginMethodSelection(false);
      this.resetWalletAvailability();
      this.eventHandler?.detachEventListeners();
      this.detachWalletManagerHandlers();

      this.styleObserver?.disconnect();
      this.styleObserver = null;
      this.walletDialogOpener = null;
      this.accountDialogOpener = null;
      this.clearCaptchaWidget();

      this.overlayPortal?.remove();
      this.overlayPortal = null;
      this.accountModalPortal?.remove();
      this.accountModalPortal = null;
      this.clearQRRenderTimer();
      this.clearModalHeightFrame();
      this.updateBodyScrollLock();
    }

    private forwardCSSVariables(portalHost: HTMLElement): void {
      const computedStyle = window.getComputedStyle(this);
      for (const varName of WALLET_CONNECTOR_CSS_VARIABLES) {
        const value = computedStyle.getPropertyValue(varName).trim();
        if (value) portalHost.style.setProperty(varName, value);
      }
      for (const varName of Object.values(DERIVED_HOVER_VARIABLES)) {
        const value = this.style.getPropertyValue(varName).trim();
        if (value) portalHost.style.setProperty(varName, value);
      }
    }

    private ensureOverlayPortal(): ShadowRoot {
      if (!this.overlayPortal) {
        this.overlayPortal = document.createElement('div');
        this.overlayPortal.setAttribute(WALLET_CONNECTOR_PORTAL_ATTRIBUTES.wallet, '');
        this.overlayPortal.attachShadow({ mode: 'open' });
        document.body.appendChild(this.overlayPortal);
      }
      this.forwardCSSVariables(this.overlayPortal);
      return this.overlayPortal.shadowRoot!;
    }

    private ensureAccountModalPortal(): ShadowRoot {
      if (!this.accountModalPortal) {
        this.accountModalPortal = document.createElement('div');
        this.accountModalPortal.setAttribute(WALLET_CONNECTOR_PORTAL_ATTRIBUTES.account, '');
        this.accountModalPortal.attachShadow({ mode: 'open' });
        document.body.appendChild(this.accountModalPortal);
      }
      this.forwardCSSVariables(this.accountModalPortal);
      return this.accountModalPortal.shadowRoot!;
    }

    public getOverlayRoot(): ShadowRoot | null {
      return this.overlayPortal?.shadowRoot ?? null;
    }

    public getAccountModalRoot(): ShadowRoot | null {
      return this.accountModalPortal?.shadowRoot ?? null;
    }

    /**
     * Update derived colors (like hover states) based on color changes
     */
    private updateDerivedColors() {
      const computedStyle = window.getComputedStyle(this);
      const primaryColor =
        computedStyle.getPropertyValue('--xc-primary-color').trim() || DEFAULT_THEME.PRIMARY_COLOR;
      const backgroundColor =
        computedStyle.getPropertyValue('--xc-background-color').trim() ||
        DEFAULT_THEME.BACKGROUND_COLOR;

      // Calculate lighter shades for hover states
      const primaryHoverColor = adjustColorBrightness(
        primaryColor,
        COLOR_ADJUSTMENT.HOVER_BRIGHTNESS
      );
      const backgroundHoverColor = adjustColorBrightness(
        backgroundColor,
        COLOR_ADJUSTMENT.HOVER_BRIGHTNESS
      );

      const derivedColors = [
        [DERIVED_HOVER_VARIABLES.primaryButtonBackground, primaryHoverColor],
        [DERIVED_HOVER_VARIABLES.connectButtonBackground, backgroundHoverColor],
        [DERIVED_HOVER_VARIABLES.accountAddressColor, primaryHoverColor],
      ] as const;
      let changed = false;

      for (const [variable, value] of derivedColors) {
        if (this.style.getPropertyValue(variable).trim() === value) continue;
        this.style.setProperty(variable, value);
        changed = true;
      }

      // Ignore style mutations caused by these internal fallback updates.
      if (changed) this.styleObserver?.takeRecords();

      // Forward updated variables to portals
      if (this.overlayPortal) this.forwardCSSVariables(this.overlayPortal);
      if (this.accountModalPortal) this.forwardCSSVariables(this.accountModalPortal);
    }

    attributeChangedCallback(name: string, oldValue: string, newValue: string) {
      if (name === 'wallets' && oldValue !== newValue) {
        this.invalidateSocialDiscovery();
        this.resetWalletAvailability();
        if (this.isConnected || this.isOpen) void this.refreshWalletAvailability();
        if (this.isOpen) {
          if (this.viewState === 'list') this.renderWalletAvailability();
          else if (this.viewState === 'social-login') {
            this.viewState = 'list';
            this.render();
          }
          return;
        }
      }
      if (this.shadow.children.length > 0) {
        this.render();
      }
    }

    /**
     * Set the WalletManager instance
     */
    setWalletManager(manager: WalletManager) {
      if (manager === this.walletManager) {
        this.attachWalletManagerHandlers();
        return;
      }

      const previousManager = this.walletManager;
      // A connected prompt belongs to the replaced manager's wallet: reject it
      // and close its modal.
      if (this.authPromptData?.prompt.review || this.authPromptData?.prompt.kind === 'mfa') {
        this.close();
      }
      this.cancelAuthPrompt();
      this.invalidateSocialDiscovery();
      const cancelledAttempt = this.walletService?.cancelPendingWork() ?? null;
      this.managerGeneration += 1;
      this.cancelLoginMethodSelection(false);
      this.invalidateWalletConnectPreInitialization(
        !this.managerOwnsPreInitializationTeardown(cancelledAttempt)
      );
      this.detachWalletManagerHandlers();
      if (previousManager && cancelledAttempt?.managerConnectionStarted) {
        void previousManager.disconnect().catch((error) => {
          logger.warn('Failed to cancel connector-owned connection on replaced manager:', error);
        });
      }
      this.walletManager = manager;
      this.refreshSocialLogins();
      this.clearQRRenderTimer();
      this.viewState = 'list';
      this.qrCodeData = null;
      this.loadingData = null;
      this.errorData = null;
      this.accountSelectionData = null;
      this.authPromptData = null;
      this.authCaptchaToken = null;
      this.resetWalletAvailability();
      this.walletService = new WalletService(this.walletManager, this);
      this.eventHandler = new EventHandler(this, this.walletService);
      this.attachWalletManagerHandlers();

      const connectedAccount = manager.connected ? manager.account : null;
      if (connectedAccount && this.connectionWaiters.size > 0) {
        this.resolveConnectionWaiters(connectedAccount);
        if (this.isOpen) this.close();
      }

      this.render();
      if (this.isConnected || this.isOpen) void this.refreshWalletAvailability();
      if (this.isOpen && this.requestedLoginMethod && !manager.connectingWallet) {
        const generation = ++this.loginMethodGeneration;
        void this.selectLoginMethod(this.requestedLoginMethod, generation).catch((error) => {
          this.failLoginMethodSelection(generation, error);
        });
      }
    }

    private attachWalletManagerHandlers(): void {
      const manager = this.walletManager;
      if (!manager || this.walletManagerHandlers) return;

      this.walletManagerHandlers = {
        connect: (account: AccountInfo) => {
          if (manager !== this.walletManager) return;
          // Preserve a WalletConnect session only when it is the adapter that
          // just connected. A different wallet completing first must release
          // this connector's unused pre-initialization resources.
          this.invalidateWalletConnectPreInitialization(
            manager.wallet !== this.preInitializationAdapter
          );
          const connectedOpenGeneration = this.openGeneration;
          const connectedId = manager.wallet?.id;
          const settledAttempt = connectedId
            ? this.walletService?.settleManagerConnection(connectedId)
            : null;
          // Listen before anyone hears about the connection and asks for a signature.
          this.walletService?.watchTransactionReviews();
          this.resolveConnectionWaiters(account);
          if (connectedId) this.recordMruId(connectedId);
          if (settledAttempt) {
            this.dispatchEvent(
              new CustomEvent('connected', {
                detail: {
                  walletId: settledAttempt.walletId,
                  ...settledAttempt.detail,
                  connectionAttemptId: settledAttempt.connectionAttemptId,
                },
              })
            );
          }
          if (this.openGeneration === connectedOpenGeneration && manager === this.walletManager) {
            if (this.isOpen) this.close();
            else this.render();
          }
        },
        disconnect: () => {
          if (manager !== this.walletManager) return;
          this.walletService?.stopTransactionReviews();
          // A connected prompt of the wallet that left can no longer be answered.
          if (this.authPromptData?.prompt.review || this.authPromptData?.prompt.kind === 'mfa') {
            this.close();
          }
          if (this.accountModalOpen) this.closeAccountModal();
          else this.render();
        },
        accountChanged: () => {
          if (manager === this.walletManager) this.render();
        },
      };

      manager.on('connect', this.walletManagerHandlers.connect);
      manager.on('disconnect', this.walletManagerHandlers.disconnect);
      manager.on('accountChanged', this.walletManagerHandlers.accountChanged);
      this.walletService?.watchTransactionReviews();
    }

    private detachWalletManagerHandlers(): void {
      this.walletService?.stopTransactionReviews();
      if (!this.walletManager || !this.walletManagerHandlers) return;
      this.walletManager.off('connect', this.walletManagerHandlers.connect);
      this.walletManager.off('disconnect', this.walletManagerHandlers.disconnect);
      this.walletManager.off('accountChanged', this.walletManagerHandlers.accountChanged);
      this.walletManagerHandlers = null;
    }

    private resolveConnectionWaiters(account: AccountInfo): void {
      const waiters = Array.from(this.connectionWaiters);
      this.connectionWaiters.clear();
      for (const waiter of waiters) waiter.resolve(account);
    }

    private rejectConnectionWaiters(
      error: Error,
      matches: (waiter: ConnectionWaiter) => boolean = () => true
    ): void {
      const waiters = Array.from(this.connectionWaiters).filter(matches);
      for (const waiter of waiters) this.connectionWaiters.delete(waiter);
      for (const waiter of waiters) waiter.reject(error);
    }

    /**
     * Parse wallet IDs from the 'wallets' attribute
     */
    private parseWalletAttribute(): string[] {
      const walletsAttr = this.getAttribute('wallets');
      if (walletsAttr === null) {
        // If no wallets attribute, use all available wallets
        return this.walletManager?.wallets.map((w) => w.id) || [];
      }
      // Parse comma-separated wallet IDs
      return walletsAttr
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0);
    }

    private refreshSocialLogins(): void {
      const registeredAdapterIds = this.walletManager
        ? new Set(this.walletManager.wallets.map((wallet) => wallet.id))
        : null;
      const seenIds = new Set<string>();
      const validSocialLogins: SocialLogin[] = [];

      for (const socialLogin of this.socialLoginInput) {
        if (!socialLogin || typeof socialLogin !== 'object') continue;
        const id = typeof socialLogin.id === 'string' ? socialLogin.id.trim() : '';
        const label = typeof socialLogin.label === 'string' ? socialLogin.label : '';
        const adapterId =
          typeof socialLogin.adapterId === 'string' ? socialLogin.adapterId.trim() : '';
        if (
          !id ||
          !label.trim() ||
          !adapterId ||
          seenIds.has(id) ||
          (registeredAdapterIds !== null && !registeredAdapterIds.has(adapterId))
        ) {
          continue;
        }
        seenIds.add(id);
        validSocialLogins.push({
          ...socialLogin,
          id,
          adapterId: adapterId as SocialLogin['adapterId'],
        });
      }

      this.validatedSocialLogins = validSocialLogins;
    }

    private invalidateSocialDiscovery(): void {
      this.socialDiscoveryGeneration += 1;
      this.socialDiscoveryController.abort();
      this.socialDiscoveryController = new AbortController();
      this.discoveredSocialLogins = [];
      this.socialDiscoveryErrors.clear();
      this.socialDiscoveryPending.clear();
    }

    private getConfiguredSocialAdapterIds(manager: WalletManager): Set<string> {
      // Explicit `socialLogins` entries opt their adapter in; dynamic discovery
      // honors the `wallets` filter like every other registered adapter.
      const adapterIds = new Set(
        this.getConfiguredSocialLogins(manager).map(({ wallet }) => wallet.id)
      );
      const allowedIds = new Set(this.parseWalletAttribute());
      for (const wallet of manager.wallets) {
        if (typeof wallet.getLoginMethods !== 'function' || !allowedIds.has(wallet.id)) continue;
        if (this.isListableAdapter(wallet)) adapterIds.add(wallet.id);
      }
      return adapterIds;
    }

    /**
     * The modal lists only adapters it can connect: credentials passed to `connect()` never
     * reach it. Hidden adapters are reported once so a missing key is not a silent omission.
     */
    private isListableAdapter(wallet: WalletAdapter): boolean {
      let missing: readonly string[];
      try {
        missing = getMissingAdapterConfiguration(wallet);
      } catch (error) {
        logger.warn(`Error checking configuration for ${wallet.id}:`, error);
        return false;
      }
      if (missing.length === 0) return true;
      const report = `${wallet.id}:${missing.join(',')}`;
      if (!this.reportedUnconfiguredWallets.has(report)) {
        this.reportedUnconfiguredWallets.add(report);
        logger.warn(
          `${wallet.name} is hidden from the wallet modal: pass ${missing.join(', ')} to its adapter constructor.`
        );
      }
      return false;
    }

    private getLoginAdapters(
      manager: WalletManager,
      configuredAdapterIds = this.getConfiguredSocialAdapterIds(manager)
    ): WalletAdapter[] {
      return manager.wallets.filter(
        (wallet) =>
          configuredAdapterIds.has(wallet.id) && typeof wallet.getLoginMethods === 'function'
      );
    }

    private getAvailableLoginAdapters(
      manager: WalletManager,
      configuredAdapterIds?: Set<string>
    ): WalletAdapter[] {
      const available = new Set(this.availableWallets);
      return this.getLoginAdapters(manager, configuredAdapterIds).filter((wallet) =>
        available.has(wallet)
      );
    }

    private getAllSocialLogins(): SocialLogin[] {
      const explicit = this.validatedSocialLogins.map((login) => ({
        login,
        key: `${login.adapterId}:${login.id}`,
      }));
      const explicitKeys = new Set(explicit.map(({ key }) => key));
      return [
        ...explicit.map(({ login }) => login),
        ...this.discoveredSocialLogins
          .filter(({ key }) => !explicitKeys.has(key))
          .map(({ login }) => login),
      ];
    }

    private getAvailableSocialLogins(): SocialLogin[] {
      const availableAdapterIds = new Set(this.availableWallets.map((wallet) => wallet.id));
      return this.getAllSocialLogins().filter((login) => availableAdapterIds.has(login.adapterId));
    }

    /** Whether anything can be offered behind the social sign-in entry. */
    private hasAvailableSocialLogin(
      manager: WalletManager,
      configuredAdapterIds?: Set<string>
    ): boolean {
      return (
        this.getAvailableLoginAdapters(manager, configuredAdapterIds).length > 0 ||
        this.getAvailableSocialLogins().length > 0
      );
    }

    private getSingleSocialLoginAdapter(
      configuredAdapterIds?: Set<string>
    ): WalletAdapter | undefined {
      if (!this.walletManager) return undefined;
      const ids = new Set([
        ...this.getAvailableLoginAdapters(this.walletManager, configuredAdapterIds).map(
          ({ id }) => id
        ),
        ...this.getAvailableSocialLogins().map(({ adapterId }) => adapterId),
      ]);
      if (ids.size !== 1) return undefined;
      return this.walletManager.wallets.find(({ id }) => ids.has(id));
    }

    private createLoginAttribution(): HTMLElement | null {
      let walletId: string | undefined;
      if (this.viewState === 'auth-prompt') walletId = this.authPromptData?.walletId;
      else if (this.viewState === 'loading') walletId = this.loadingData?.walletId;
      else if (this.viewState === 'error') walletId = this.errorData?.walletId;
      const adapter =
        this.viewState === 'social-login'
          ? this.getSingleSocialLoginAdapter()
          : this.walletManager?.wallets.find(({ id }) => id === walletId);
      const branding = adapter?.loginBranding;
      if (!branding?.label.trim()) return null;
      const logo = createWalletImage(branding.logo, branding.label, { height: 13 });
      if (!logo) return null;
      const footer = document.createElement('div');
      footer.className = 'auth-provider-attribution';
      footer.append(logo);
      return footer;
    }

    private normalizeLoginMethods(
      wallet: WalletAdapter,
      methods: readonly WalletLoginMethod[]
    ): DiscoveredSocialLogin[] {
      const seen = new Set<string>();
      const normalized: DiscoveredSocialLogin[] = [];
      for (const method of methods) {
        const id = typeof method?.id === 'string' ? method.id.trim() : '';
        const label = typeof method?.label === 'string' ? method.label.trim() : '';
        if (!id || !label || seen.has(id)) continue;
        seen.add(id);
        normalized.push({
          key: `${wallet.id}:${id}`,
          login: {
            id: `discovered:${wallet.id}:${id}`,
            label,
            adapterId: wallet.id,
            icon: typeof method.icon === 'string' ? method.icon : undefined,
            connectOptions: method.connectOptions,
          },
        });
      }
      return normalized;
    }

    private isCurrentSocialDiscovery(manager: WalletManager, generation: number): boolean {
      return (
        this.isOpen &&
        this.viewState === 'social-login' &&
        manager === this.walletManager &&
        generation === this.socialDiscoveryGeneration
      );
    }

    private async discoverSocialLoginAdapter(
      manager: WalletManager,
      wallet: WalletAdapter,
      generation: number
    ): Promise<void> {
      // One controller per request: aborted when discovery is invalidated, and
      // after the request settles or times out so adapters stop network work.
      const controller = new AbortController();
      const discoverySignal = this.socialDiscoveryController.signal;
      const abort = (): void => controller.abort();
      discoverySignal.addEventListener('abort', abort, { once: true });
      try {
        const methods = await withTimeout<readonly WalletLoginMethod[] | null>(
          async () => {
            try {
              return await wallet.getLoginMethods!({ signal: controller.signal });
            } catch (error) {
              // An aborted request is a discovery the user moved away from.
              if (!controller.signal.aborted) {
                logger.warn(`Failed to load sign-in methods for ${wallet.id}:`, error);
              }
              return null;
            }
          },
          TIMINGS.SOCIAL_DISCOVERY_TIMEOUT,
          null
        );
        if (methods === null) throw new Error('Sign-in method discovery failed or timed out');
        if (!this.isCurrentSocialDiscovery(manager, generation)) return;
        this.discoveredSocialLogins = [
          ...this.discoveredSocialLogins.filter(({ login }) => login.adapterId !== wallet.id),
          ...this.normalizeLoginMethods(wallet, methods),
        ];
        this.socialDiscoveryErrors.delete(wallet.id);
      } catch {
        if (!this.isCurrentSocialDiscovery(manager, generation)) return;
        this.socialDiscoveryErrors.set(wallet.id, {
          adapterId: wallet.id,
          adapterName: wallet.name,
        });
      } finally {
        discoverySignal.removeEventListener('abort', abort);
        controller.abort();
        if (this.isCurrentSocialDiscovery(manager, generation)) {
          this.socialDiscoveryPending.delete(wallet.id);
          this.render();
        }
      }
    }

    private discoverSocialLogins(manager: WalletManager, generation: number): void {
      const adapters = this.getAvailableLoginAdapters(manager);
      for (const wallet of adapters) {
        void this.discoverSocialLoginAdapter(manager, wallet, generation);
      }
      if (adapters.length === 0) this.render();
    }

    public retrySocialLoginDiscovery(adapterId: string): void {
      const manager = this.walletManager;
      if (!manager || this.viewState !== 'social-login') return;
      const wallet = this.getAvailableLoginAdapters(manager).find(({ id }) => id === adapterId);
      if (!wallet) return;
      this.discoveredSocialLogins = this.discoveredSocialLogins.filter(
        ({ login }) => login.adapterId !== adapterId
      );
      this.socialDiscoveryErrors.delete(adapterId);
      this.socialDiscoveryPending.add(adapterId);
      const generation = this.socialDiscoveryGeneration;
      this.render();
      void this.discoverSocialLoginAdapter(manager, wallet, generation);
    }

    private clearWalletAvailabilityTimer(): void {
      if (this.walletAvailabilityTimer === null) return;
      clearTimeout(this.walletAvailabilityTimer);
      this.walletAvailabilityTimer = null;
    }

    private resetWalletAvailability(): void {
      this.walletAvailabilityGeneration += 1;
      this.clearWalletAvailabilityTimer();
      this.walletAvailabilityPromise = null;
      this.availableWallets = [];
      this.unavailableWallets = [];
      this.walletAvailabilityChecked = false;
      this.walletAvailabilityUpdatedAt = -Infinity;
      this.walletAvailabilityFullRefreshAt = -Infinity;
      this.walletAvailabilityRetryDelay = TIMINGS.WALLET_AVAILABILITY_RETRY;
      this.walletAvailabilityWallets = null;
    }

    private scheduleWalletAvailabilityRefresh(): void {
      this.clearWalletAvailabilityTimer();
      if (!this.isOpen || this.viewState !== 'list' || !this.walletManager) return;
      const fullRefreshAt =
        this.walletAvailabilityFullRefreshAt + TIMINGS.WALLET_AVAILABILITY_REFRESH;
      const refreshAt =
        this.unavailableWallets.length > 0
          ? Math.min(
              fullRefreshAt,
              this.walletAvailabilityUpdatedAt + this.walletAvailabilityRetryDelay
            )
          : fullRefreshAt;
      const remaining = Math.max(0, refreshAt - Date.now());
      this.walletAvailabilityTimer = setTimeout(() => {
        this.walletAvailabilityTimer = null;
        void this.refreshWalletAvailability();
      }, remaining);
    }

    private getConfiguredWallets(manager: WalletManager): WalletAdapter[] {
      const walletsById = new Map(manager.wallets.map((wallet) => [wallet.id, wallet]));
      const socialAdapterIds = this.getConfiguredSocialAdapterIds(manager);
      return [...new Set([...this.parseWalletAttribute(), ...socialAdapterIds])]
        .map((id) => walletsById.get(id))
        .filter(
          (wallet): wallet is WalletAdapter =>
            wallet !== undefined && this.isListableAdapter(wallet)
        );
    }

    private getConfiguredSocialLogins(
      manager: WalletManager
    ): Array<{ login: SocialLogin; wallet: WalletAdapter }> {
      const walletsById = new Map(manager.wallets.map((wallet) => [wallet.id, wallet]));
      const configured: Array<{ login: SocialLogin; wallet: WalletAdapter }> = [];
      for (const login of this.validatedSocialLogins) {
        const wallet = walletsById.get(login.adapterId);
        if (wallet && this.isListableAdapter(wallet)) configured.push({ login, wallet });
      }
      return configured;
    }

    private matchesWalletAvailability(wallets: WalletAdapter[]): boolean {
      return (
        this.walletAvailabilityWallets?.length === wallets.length &&
        wallets.every((wallet, index) => wallet === this.walletAvailabilityWallets?.[index])
      );
    }

    private refreshWalletAvailability(retryUnavailable = false): Promise<void> {
      const manager = this.walletManager;
      if (!manager) return Promise.resolve();
      if (retryUnavailable) this.walletAvailabilityRetryDelay = TIMINGS.WALLET_AVAILABILITY_RETRY;
      const wallets = this.getConfiguredWallets(manager);
      if (!this.matchesWalletAvailability(wallets)) {
        const available = this.availableWallets.filter((wallet) => wallets.includes(wallet));
        const unavailable = this.unavailableWallets.filter((wallet) => wallets.includes(wallet));
        this.resetWalletAvailability();
        this.walletAvailabilityWallets = wallets;
        this.availableWallets = available;
        this.unavailableWallets = unavailable;
        this.walletAvailabilityChecked = available.length + unavailable.length === wallets.length;
        if (this.isOpen && this.viewState === 'list') this.renderWalletAvailability();
      }
      if (this.walletAvailabilityPromise) return this.walletAvailabilityPromise;
      const fresh =
        this.walletAvailabilityChecked &&
        Date.now() - this.walletAvailabilityFullRefreshAt < TIMINGS.WALLET_AVAILABILITY_REFRESH;
      if (
        fresh &&
        (this.unavailableWallets.length === 0 ||
          (!retryUnavailable &&
            Date.now() - this.walletAvailabilityUpdatedAt < this.walletAvailabilityRetryDelay))
      ) {
        this.scheduleWalletAvailabilityRefresh();
        return Promise.resolve();
      }
      const walletsToCheck = fresh ? this.unavailableWallets : wallets;

      this.clearWalletAvailabilityTimer();
      const generation = this.walletAvailabilityGeneration;
      const results = new Map<WalletAdapter, boolean>([
        ...this.availableWallets.map((wallet) => [wallet, true] as const),
        ...this.unavailableWallets.map((wallet) => [wallet, false] as const),
      ]);
      const publishResults = (complete: boolean): void => {
        if (generation !== this.walletAvailabilityGeneration || manager !== this.walletManager) {
          return;
        }
        if (!this.matchesWalletAvailability(this.getConfiguredWallets(manager))) {
          void this.refreshWalletAvailability();
          return;
        }
        this.availableWallets = wallets.filter((wallet) => results.get(wallet) === true);
        this.unavailableWallets = wallets.filter((wallet) => results.get(wallet) === false);
        if (complete) {
          this.walletAvailabilityPromise = null;
          this.walletAvailabilityChecked = true;
          this.walletAvailabilityUpdatedAt = Date.now();
          if (!fresh) {
            this.walletAvailabilityFullRefreshAt = this.walletAvailabilityUpdatedAt;
          } else {
            // Back off the quick retries: an extension that is still injecting
            // shows up within the first few, and one that is not installed is
            // left to the regular refresh instead of being probed twice a second.
            this.walletAvailabilityRetryDelay = Math.min(
              this.walletAvailabilityRetryDelay * 2,
              TIMINGS.WALLET_AVAILABILITY_REFRESH
            );
          }
        }
        if (this.isOpen && this.viewState === 'list') this.renderWalletAvailability();
        if (complete) this.scheduleWalletAvailabilityRefresh();
      };
      const discovery = Promise.all(
        walletsToCheck.map(async (wallet) => {
          results.set(wallet, await checkWalletAvailability(manager, wallet, retryUnavailable));
          publishResults(false);
        })
      ).then(() => publishResults(true));
      this.walletAvailabilityPromise = discovery;
      return discovery;
    }

    /** Update discovery results without replacing the dialog or its focused controls. */
    private renderWalletAvailability(): void {
      const root = this.getOverlayRoot();
      const content = root?.querySelector<HTMLElement>('.content');
      if (!root || !content) return;
      const next = this.createWalletListView().querySelector<HTMLElement>('.content');
      if (!next || content.isEqualNode(next)) return;
      this.clearModalHeightFrame();
      const focused = root.activeElement;
      const buttons = [...content.querySelectorAll<HTMLElement>('button')];
      for (const button of next.querySelectorAll<HTMLElement>('button')) {
        const existing = buttons.find((candidate) => candidate.outerHTML === button.outerHTML);
        if (existing) button.replaceWith(existing);
      }
      replaceViewChildren(content, ...next.childNodes);
      content.setAttribute('aria-busy', next.getAttribute('aria-busy') ?? 'false');
      const modal = root.querySelector<HTMLElement>('.modal');
      if (modal) modal.style.height = '';
      if (focused instanceof HTMLElement && content.contains(focused)) {
        focused.focus({ preventScroll: true });
      } else if (focused && focused !== content && buttons.includes(focused as HTMLElement)) {
        content.focus({ preventScroll: true });
      }
      this.eventHandler?.attachEventListeners();
    }

    private createWalletListView(): DocumentFragment {
      const socialAdapterIds = this.walletManager
        ? this.getConfiguredSocialAdapterIds(this.walletManager)
        : new Set<string>();
      const availableWallets = this.availableWallets.filter(
        (wallet) => !socialAdapterIds.has(wallet.id)
      );
      const unavailableWallets = this.unavailableWallets.filter(
        (wallet) => !socialAdapterIds.has(wallet.id)
      );
      const unavailableWalletIds = new Set(unavailableWallets.map((wallet) => wallet.id));
      const checkedWallets = this.showUnavailable
        ? this.parseWalletAttribute()
            .map((id) =>
              [...availableWallets, ...unavailableWallets].find((wallet) => wallet.id === id)
            )
            .filter((wallet): wallet is WalletAdapter => wallet !== undefined)
        : availableWallets;
      const wallets = this.showUnavailable
        ? this.orderVisibleWallets(checkedWallets, unavailableWalletIds)
        : this.orderByMru(checkedWallets);
      const primaryWallet = this.primaryWalletId
        ? (wallets.find(
            (wallet) => wallet.id === this.primaryWalletId && !unavailableWalletIds.has(wallet.id)
          ) ?? null)
        : null;
      return renderWalletListView(
        primaryWallet,
        wallets.filter((wallet) => wallet !== primaryWallet),
        unavailableWalletIds,
        !!this.walletManager && !this.walletAvailabilityChecked,
        !!this.walletManager && this.hasAvailableSocialLogin(this.walletManager, socialAdapterIds),
        this.getSingleSocialLoginAdapter(socialAdapterIds)?.icon
      );
    }

    private createSocialLoginView(): DocumentFragment {
      return renderSocialLoginView(this.getAvailableSocialLogins(), {
        loading: this.socialDiscoveryPending.size > 0,
        errors: [...this.socialDiscoveryErrors.values()],
      });
    }

    /** localStorage key holding the most-recently-used wallet ids (newest first). */
    private static readonly MRU_STORAGE_KEY = 'xrpl-connect:mru-wallets';

    /**
     * Read the most-recently-used wallet ids (newest first). Never throws —
     * storage may be unavailable or hold malformed data.
     */
    private loadMruIds(): string[] {
      try {
        if (typeof localStorage === 'undefined') return [];
        const raw = localStorage.getItem(WalletConnectorElementImpl.MRU_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed)
          ? parsed.filter((id): id is string => typeof id === 'string')
          : [];
      } catch {
        return [];
      }
    }

    /** Move a wallet id to the front of the most-recently-used list. */
    private recordMruId(id: string): void {
      try {
        if (typeof localStorage === 'undefined') return;
        const next = [id, ...this.loadMruIds().filter((existing) => existing !== id)].slice(0, 10);
        localStorage.setItem(WalletConnectorElementImpl.MRU_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage failures — MRU ordering is a non-critical enhancement.
      }
    }

    /**
     * Return wallets ordered by most-recently-used first, keeping the given
     * (availability) order for wallets with no usage history.
     */
    private orderByMru(wallets: WalletAdapter[]): WalletAdapter[] {
      return orderWalletsByMru(wallets, this.loadMruIds());
    }

    /** Reorder available wallets by MRU without moving unavailable-wallet slots. */
    private orderVisibleWallets(
      wallets: WalletAdapter[],
      unavailableWalletIds: ReadonlySet<string>
    ): WalletAdapter[] {
      const orderedAvailable = this.orderByMru(
        wallets.filter((wallet) => !unavailableWalletIds.has(wallet.id))
      );
      let availableIndex = 0;
      return wallets.map((wallet) =>
        unavailableWalletIds.has(wallet.id) ? wallet : orderedAvailable[availableIndex++]
      );
    }

    /**
     * Open the modal
     */
    async open() {
      if (this.isOpen) return;
      this.beginOpen();
      this.render();
      void this.refreshWalletAvailability(true);
      this.dispatchEvent(new CustomEvent('open'));

      // Pre-initialize WalletConnect to reduce loading time
      this.preInitializeWalletConnect();
    }

    /** Mark the modal open; the caller renders its first view. */
    private beginOpen(): void {
      this.walletDialogOpener = this.captureFocusReturnTarget();
      this.openGeneration += 1;
      this.isOpen = true;
      this.isFirstOpen = true;
      this.updateBodyScrollLock();
    }

    /**
     * Open the modal and resolve once a wallet is connected, or reject if the
     * user closes the modal first. Lets callers `await` a connection in one call
     * instead of wiring up `connected` / `close` event listeners themselves.
     */
    openAndWait(options: WalletConnectorOpenOptions = {}): Promise<AccountInfo> {
      const manager = this.walletManager;
      if (!manager) {
        return Promise.reject(new Error('WalletManager must be set before opening the modal.'));
      }
      if (manager.connected && manager.account) {
        return Promise.resolve(manager.account);
      }

      const loginMethod = options.loginMethod?.trim() || null;
      if (
        loginMethod &&
        this.requestedLoginMethod &&
        this.requestedLoginMethod.toLowerCase() !== loginMethod.toLowerCase()
      ) {
        return Promise.reject(
          new Error(
            `A connection is already waiting for the ${this.requestedLoginMethod} sign-in method.`
          )
        );
      }
      const sameRequestedMethod =
        loginMethod !== null &&
        this.requestedLoginMethod?.toLowerCase() === loginMethod.toLowerCase();
      const shouldSelectLoginMethod = loginMethod !== null && !sameRequestedMethod;
      if (shouldSelectLoginMethod && manager.connectingWallet) {
        // Waiting here would resolve with a connection the caller did not ask for.
        return Promise.reject(
          new Error(
            `Cannot start the ${loginMethod} sign-in method while another connection is in progress.`
          )
        );
      }
      if (shouldSelectLoginMethod) this.requestedLoginMethod = loginMethod;

      return new Promise<AccountInfo>((resolve, reject) => {
        this.connectionWaiters.add({ resolve, reject, requestedLoginMethod: loginMethod !== null });
        if (!this.isOpen) {
          void this.open().catch((error) => {
            this.rejectConnectionWaiters(error instanceof Error ? error : new Error(String(error)));
          });
        }
        if (shouldSelectLoginMethod) {
          const generation = ++this.loginMethodGeneration;
          void this.selectLoginMethod(loginMethod, generation).catch((error) => {
            this.failLoginMethodSelection(generation, error);
          });
        }
      });
    }

    /**
     * Close the modal
     */
    close() {
      const wasOpen = this.isOpen;
      this.cancelAuthPrompt();
      this.invalidateSocialDiscovery();
      const cancelledAttempt = this.cancelPendingConnection();
      this.openGeneration += 1;
      this.isOpen = false;
      this.requestedLoginMethod = null;
      this.cancelLoginMethodSelection(false);
      this.clearWalletAvailabilityTimer();
      this.invalidateWalletConnectPreInitialization(
        !this.managerOwnsPreInitializationTeardown(cancelledAttempt)
      );
      this.rejectConnectionWaiters(new Error('Modal closed before a wallet was connected.'));

      this.clearQRRenderTimer();
      this.updateBodyScrollLock();

      // Reset state to wallet list view when closing
      this.viewState = 'list';
      this.qrCodeData = null;
      this.loadingData = null;
      this.errorData = null;
      this.accountSelectionData = null;
      this.render();
      if (wasOpen) {
        this.restoreFocus(this.walletDialogOpener);
        this.walletDialogOpener = null;
      }
      this.dispatchEvent(
        new CustomEvent('close', {
          detail: cancelledAttempt
            ? { connectionAttemptId: cancelledAttempt.connectionAttemptId }
            : undefined,
        })
      );
    }

    /**
     * Toggle the modal
     */
    toggle() {
      if (this.isOpen) {
        this.close();
      } else {
        this.open();
      }
    }

    /**
     * Open the account details modal
     */
    public openAccountModal() {
      if (!this.accountModalOpen) {
        this.accountDialogOpener = this.captureFocusReturnTarget();
      }
      this.accountModalOpen = true;
      this.updateBodyScrollLock();
      this.render();
    }

    /**
     * Close the account details modal
     */
    public closeAccountModal() {
      const wasOpen = this.accountModalOpen;
      this.accountModalOpen = false;
      this.updateBodyScrollLock();
      this.render();
      if (wasOpen) {
        this.restoreFocus(this.accountDialogOpener);
        this.accountDialogOpener = null;
      }
    }

    /**
     * Disconnect wallet from the account modal
     */
    public async disconnectFromAccountModal() {
      const manager = this.walletManager;
      try {
        await manager?.disconnect();
      } catch (error) {
        logger.error('Failed to disconnect:', error);
      }
      // The manager's 'disconnect' event usually closes the modal; close it here
      // too when the session ended without that event (e.g. partial cleanup).
      if (manager === this.walletManager && !manager?.connected && this.accountModalOpen) {
        this.closeAccountModal();
      }
    }

    public connectSocialLogin(socialLoginId: string): void {
      void this.startSocialLogin(socialLoginId);
    }

    /** Start a social login; the result settles with its connection attempt. */
    private startSocialLogin(socialLoginId: string): Promise<void> | undefined {
      const socialLogin = this.getAllSocialLogins().find(({ id }) => id === socialLoginId);
      const manager = this.walletManager;
      const wallet = socialLogin
        ? manager?.wallets.find(({ id }) => id === socialLogin.adapterId)
        : undefined;
      const configuredAdapterIds = manager
        ? this.getConfiguredSocialAdapterIds(manager)
        : new Set<string>();
      if (!socialLogin || !wallet || !configuredAdapterIds.has(wallet.id) || !this.walletService)
        return undefined;

      return this.walletService.connectWallet(socialLogin.adapterId, socialLogin.connectOptions, {
        socialLoginId: socialLogin.id,
        label: socialLogin.label,
        icon: socialLogin.icon ?? wallet.icon,
      });
    }

    private cancelLoginMethodSelection(clearRequested = true): void {
      this.loginMethodController?.abort();
      this.loginMethodController = null;
      this.loginMethodGeneration += 1;
      if (clearRequested) this.requestedLoginMethod = null;
    }

    private failLoginMethodSelection(generation: number, value: unknown): void {
      if (generation !== this.loginMethodGeneration) return;
      const error = value instanceof Error ? value : new Error(String(value));
      this.requestedLoginMethod = null;
      this.loginMethodController = null;
      // Callers that did not ask for this method can still connect another way.
      this.rejectConnectionWaiters(error, (waiter) => waiter.requestedLoginMethod);
      this.showWalletList();
    }

    /** Find and start a discovered login method requested by openAndWait(). */
    private async selectLoginMethod(method: string, generation: number): Promise<void> {
      // The request ends with the connection it started, or now if it started none.
      let connection: Promise<void> | undefined;
      const release = (): void => {
        if (generation === this.loginMethodGeneration) this.requestedLoginMethod = null;
      };
      const manager = this.walletManager;
      if (!manager || !this.walletService) {
        release();
        throw new Error(`Sign-in method "${method}" is not available.`);
      }
      if (manager.connectingWallet) {
        // The waiter settles with the connection already in progress.
        release();
        return;
      }
      const controller = new AbortController();
      this.loginMethodController = controller;
      const isCurrent = () =>
        this.isOpen &&
        generation === this.loginMethodGeneration &&
        manager === this.walletManager &&
        !controller.signal.aborted &&
        this.loginMethodController === controller;
      try {
        await this.refreshWalletAvailability(true);
        if (!isCurrent() || manager.connectingWallet) return;

        const normalized = method.trim().toLowerCase();
        const explicitLogins = this.getAvailableSocialLogins();
        const explicitIdMatches = explicitLogins.filter(
          (login) => login.id.toLowerCase() === normalized
        );
        if (explicitIdMatches.length > 1) {
          throw new Error(`Sign-in method "${method}" is ambiguous.`);
        }
        if (explicitIdMatches.length === 1) {
          connection = this.startSocialLogin(explicitIdMatches[0].id);
          if (!connection) throw new Error(`Sign-in method "${method}" is not available.`);
          return;
        }

        type LoginCandidate = {
          adapterId: string;
          id: string;
          label: string;
          icon?: string;
          connectOptions?: WalletLoginMethod['connectOptions'];
        };
        const labelCandidates: LoginCandidate[] = explicitLogins
          .filter((login) => login.label.trim().toLowerCase() === normalized)
          .map((login) => ({
            adapterId: login.adapterId,
            id: login.id,
            label: login.label,
            icon: login.icon,
            connectOptions: login.connectOptions,
          }));
        const exactIdCandidates: LoginCandidate[] = [];

        for (const wallet of this.getAvailableLoginAdapters(manager)) {
          if (!wallet.getLoginMethods) continue;
          const adapterController = new AbortController();
          const abortAdapter = (): void => adapterController.abort();
          if (controller.signal.aborted) adapterController.abort();
          else controller.signal.addEventListener('abort', abortAdapter, { once: true });
          let methods: readonly WalletLoginMethod[];
          try {
            methods = await withTimeout(
              () => wallet.getLoginMethods!({ signal: adapterController.signal }),
              TIMINGS.SOCIAL_DISCOVERY_TIMEOUT,
              [] as readonly WalletLoginMethod[]
            );
          } catch (error) {
            if (!controller.signal.aborted) {
              logger.warn(`Failed to select sign-in method for ${wallet.id}:`, error);
            }
            continue;
          } finally {
            controller.signal.removeEventListener('abort', abortAdapter);
            adapterController.abort();
          }
          if (!isCurrent() || manager.connectingWallet) return;
          for (const candidate of methods) {
            const id = candidate.id?.trim();
            const label = candidate.label?.trim();
            if (!id || !label) continue;
            const normalizedId = id.toLowerCase();
            const normalizedLabel = label.toLowerCase();
            const mapped = {
              adapterId: wallet.id,
              // The same id the chooser reports for this discovered method.
              id: `discovered:${wallet.id}:${id}`,
              label,
              icon: candidate.icon ?? wallet.icon,
              connectOptions: candidate.connectOptions,
            } satisfies LoginCandidate;
            if (normalizedId === normalized) exactIdCandidates.push(mapped);
            else if (normalizedLabel === normalized) labelCandidates.push(mapped);
          }
        }

        const matches = exactIdCandidates.length > 0 ? exactIdCandidates : labelCandidates;
        if (matches.length !== 1) {
          throw new Error(
            matches.length > 1
              ? `Sign-in method "${method}" is ambiguous.`
              : `Sign-in method "${method}" is not available.`
          );
        }
        if (!isCurrent() || manager.connectingWallet) return;
        const selected = matches[0];
        connection = this.walletService.connectWallet(selected.adapterId, selected.connectOptions, {
          socialLoginId: selected.id,
          label: selected.label,
          icon: selected.icon,
        });
      } finally {
        if (this.loginMethodController === controller) this.loginMethodController = null;
        if (connection) void connection.then(release, release);
        else release();
      }
    }

    public showAuthPrompt(
      prompt: WalletAuthPrompt,
      walletId: string,
      walletName: string,
      walletIcon?: string
    ): void {
      if (prompt.review) {
        this.showTransactionReview(prompt, walletId, walletName, walletIcon);
        return;
      }
      if (prompt.kind === 'mfa') {
        this.showMfaPrompt(prompt, walletId, walletName, walletIcon);
        return;
      }
      if (!this.isOpen) {
        // A prompt nobody can see would leave its connection waiting forever.
        this.cancelPrompt(prompt);
        return;
      }
      this.authCaptchaToken = null;
      this.authPromptData = {
        prompt,
        walletId,
        walletName,
        walletIcon,
        values: Object.create(null) as Record<string, string>,
        busy: false,
        error: null,
        approvalLocked: false,
      };
      this.viewState = 'auth-prompt';
      this.qrCodeData = null;
      this.loadingData = null;
      this.errorData = null;
      this.accountSelectionData = null;
      this.render();
    }

    /** Show a connected-wallet MFA challenge, opening the portal when necessary. */
    private showMfaPrompt(
      prompt: WalletAuthPrompt,
      walletId: string,
      walletName: string,
      walletIcon?: string
    ): void {
      if (this.authPromptData?.prompt === prompt) return;
      this.clearAuthPromptState(true);
      this.invalidateSocialDiscovery();
      this.clearWalletAvailabilityTimer();
      if (this.accountModalOpen) this.closeAccountModal();
      const opening = !this.isOpen;
      if (opening) this.beginOpen();

      this.authPromptData = {
        prompt,
        walletId,
        walletName,
        walletIcon,
        values: Object.create(null) as Record<string, string>,
        busy: false,
        error: null,
        approvalLocked: false,
      };
      this.viewState = 'auth-prompt';
      this.qrCodeData = null;
      this.loadingData = null;
      this.errorData = null;
      this.accountSelectionData = null;
      this.render();
      if (opening) this.dispatchEvent(new CustomEvent('open'));
    }

    /**
     * Show a connected wallet's transaction review, opening the modal for it.
     * Approval stays locked briefly so a click aimed at the page, or the second
     * click of a double click, cannot approve a review that just appeared.
     */
    public showTransactionReview(
      prompt: WalletAuthPrompt,
      walletId: string,
      walletName: string,
      walletIcon?: string
    ): void {
      if (this.authPromptData?.prompt === prompt) return;
      if (!isTransactionReviewPrompt(prompt)) {
        logger.warn(`Rejected an incomplete transaction review from ${walletId}`);
        this.cancelPrompt(prompt);
        return;
      }
      // Only one review is answerable at a time; a newer one rejects the one on screen.
      this.clearAuthPromptState(true);
      this.invalidateSocialDiscovery();
      this.clearWalletAvailabilityTimer();
      if (this.accountModalOpen) this.closeAccountModal();
      const opening = !this.isOpen;
      if (opening) this.beginOpen();

      const state: AuthPromptState = {
        prompt,
        walletId,
        walletName,
        walletIcon,
        values: Object.create(null) as Record<string, string>,
        busy: false,
        error: null,
        approvalLocked: true,
      };
      this.authPromptData = state;
      this.viewState = 'auth-prompt';
      this.qrCodeData = null;
      this.loadingData = null;
      this.errorData = null;
      this.accountSelectionData = null;
      this.render();
      this.reviewApprovalTimer = setTimeout(() => {
        this.reviewApprovalTimer = null;
        if (this.authPromptData !== state) return;
        state.approvalLocked = false;
        const submitButton = this.getOverlayRoot()?.querySelector<HTMLButtonElement>(
          '#auth-prompt-submit-button'
        );
        if (submitButton) submitButton.disabled = state.busy;
      }, TIMINGS.TRANSACTION_REVIEW_APPROVAL_DELAY);
      if (opening) this.dispatchEvent(new CustomEvent('open'));
    }

    public endTransactionReview(walletId: string): void {
      const state = this.authPromptData;
      if (state?.walletId !== walletId || (!state.prompt.review && state.prompt.kind !== 'mfa'))
        return;
      // The wallet already settled this connected prompt; there is nothing to cancel.
      this.clearAuthPromptState(false);
      this.close();
    }

    private cancelPrompt(prompt: WalletAuthPrompt): void {
      try {
        prompt.cancel();
      } catch (error) {
        logger.warn('Failed to cancel authentication prompt:', error);
      }
    }

    public async submitAuthPrompt(): Promise<void> {
      const state = this.authPromptData;
      const submit = state?.prompt.submit;
      if (!state || !submit || state.busy || state.approvalLocked) return;

      const form = this.getOverlayRoot()?.querySelector<HTMLFormElement>('#auth-prompt-form');
      if (!form) return;
      const values: Record<string, string> = { ...state.values };
      for (const input of form.querySelectorAll<HTMLInputElement>('[data-auth-field]')) {
        if (input.name) values[input.name] = input.value;
      }

      const codeField = (state.prompt.fields ?? []).find(
        (field) => getAuthCodeLength(field) !== null
      );
      if (codeField) {
        const codeLength = getAuthCodeLength(codeField)!;
        const code = normalizeAuthCodeValue(values[codeField.name] ?? '').slice(0, codeLength);
        values[codeField.name] = code;
        if (code.length !== codeLength) {
          state.values = values;
          this.setAuthPromptError(`Enter the ${codeLength}-digit code.`);
          return;
        }
      }
      state.values = values;

      if (state.prompt.captcha) {
        if (!this.authCaptchaToken) {
          this.setAuthPromptError(CAPTCHA_ERRORS.required);
          return;
        }
        values.captchaToken = this.authCaptchaToken;
      }

      // Update in place: a full render would replace the solved CAPTCHA widget
      // with a fresh challenge while its token is being submitted.
      this.setAuthPromptBusy(state, true);
      try {
        await submit(values);
      } catch (error) {
        if (this.authPromptData === state) {
          state.error = error instanceof Error ? error.message : String(error);
        }
      } finally {
        if (this.authPromptData === state) {
          state.busy = false;
          // The submitted CAPTCHA token is single-use; render mounts a fresh challenge.
          this.renderedAuthPrompt = null;
          this.render();
        }
      }
    }

    public async runAuthPromptSecondaryAction(): Promise<void> {
      const state = this.authPromptData;
      const run = state?.prompt.secondaryAction?.run;
      if (!state || !run || state.busy) return;

      const form = this.getOverlayRoot()?.querySelector<HTMLFormElement>('#auth-prompt-form');
      for (const input of form?.querySelectorAll<HTMLInputElement>('[data-auth-field]') ?? []) {
        if (input.name) state.values[input.name] = input.value;
      }

      // Secondary actions (e.g. resending a code) keep the solved CAPTCHA.
      this.setAuthPromptBusy(state, true);
      try {
        await run();
      } catch (error) {
        if (this.authPromptData === state) {
          state.error = error instanceof Error ? error.message : String(error);
        }
      } finally {
        if (this.authPromptData === state) {
          this.setAuthPromptBusy(state, false);
          if (state.error) this.setAuthPromptError(state.error);
        }
      }
    }

    public cancelAuthPrompt(): void {
      this.clearAuthPromptState(true);
    }

    private setAuthPromptBusy(state: AuthPromptState, busy: boolean): void {
      state.busy = busy;
      if (busy) state.error = null;
      const root = this.getOverlayRoot();
      const dialog = this.getDialog('wallet');
      if (!root || !dialog) return;
      const active = root.activeElement;
      updateAuthPromptBusy(root, state.prompt, busy);
      if (busy) {
        const errorElement = root.querySelector<HTMLElement>('#auth-prompt-error');
        if (errorElement) {
          errorElement.hidden = true;
          errorElement.textContent = '';
        }
        // Keep focus inside the dialog when the focused control becomes disabled.
        if (active instanceof HTMLElement && active.matches(':disabled')) dialog.focus();
      } else if (active === dialog) {
        this.focusAuthPromptControl(dialog);
      }
    }

    private focusAuthPromptControl(dialog: HTMLElement): void {
      (
        dialog.querySelector<HTMLElement>('[data-auth-field]:not([disabled])') ??
        this.getDialogFocusables(dialog)[0] ??
        dialog
      ).focus();
    }

    private setAuthPromptError(message: string): void {
      const state = this.authPromptData;
      if (!state) return;
      state.error = message;
      const errorElement = this.getOverlayRoot()?.querySelector<HTMLElement>('#auth-prompt-error');
      if (!errorElement) return;
      errorElement.hidden = false;
      errorElement.textContent = message;
    }

    /** Tear down the prompt; `callCancel` also notifies the adapter that issued it. */
    private clearAuthPromptState(callCancel: boolean): void {
      const state = this.authPromptData;
      this.authPromptData = null;
      this.clearCaptchaWidget();
      if (this.reviewApprovalTimer !== null) {
        clearTimeout(this.reviewApprovalTimer);
        this.reviewApprovalTimer = null;
      }
      if (!state || !callCancel) return;
      this.cancelPrompt(state.prompt);
    }

    /** Remove the CAPTCHA widget; its token is only valid with the widget that issued it. */
    private clearCaptchaWidget(): void {
      this.captchaGeneration += 1;
      this.authCaptchaToken = null;
      const cleanup = this.captchaCleanup;
      this.captchaCleanup = null;
      cleanup?.();
    }

    private async mountCaptchaWidget(): Promise<void> {
      const state = this.authPromptData;
      const captcha = state?.prompt.captcha;
      const container = this.getOverlayRoot()?.querySelector<HTMLElement>('#auth-prompt-captcha');
      if (!state || !captcha || !container) return;
      const generation = this.captchaGeneration;
      try {
        const cleanup = await renderCaptchaWidget(
          container,
          captcha.provider,
          captcha.siteKey,
          this.nonce,
          (token) => {
            if (this.captchaGeneration !== generation || this.authPromptData !== state) return;
            this.authCaptchaToken = token;
            if (state.error && CAPTCHA_ERROR_MESSAGES.has(state.error)) {
              state.error = null;
              const errorElement =
                this.getOverlayRoot()?.querySelector<HTMLElement>('#auth-prompt-error');
              if (errorElement) {
                errorElement.hidden = true;
                errorElement.textContent = '';
              }
            }
          },
          () => {
            if (this.captchaGeneration === generation && this.authPromptData === state) {
              this.authCaptchaToken = null;
              this.setAuthPromptError(CAPTCHA_ERRORS.expired);
            }
          },
          () => {
            if (this.captchaGeneration === generation && this.authPromptData === state) {
              this.authCaptchaToken = null;
              this.setAuthPromptError(CAPTCHA_ERRORS.rejected);
            }
          }
        );
        if (this.captchaGeneration !== generation || this.authPromptData !== state) {
          cleanup();
          return;
        }
        this.captchaCleanup = cleanup;
      } catch {
        if (this.captchaGeneration === generation && this.authPromptData === state) {
          this.setAuthPromptError(CAPTCHA_ERRORS.unavailable);
        }
      }
    }

    private async mountAuthPromptQRCode(): Promise<void> {
      const state = this.authPromptData;
      const payload = state?.prompt.qrCode;
      const container = this.getOverlayRoot()?.querySelector<HTMLElement>(
        '.auth-prompt-qr-container'
      );
      if (!state || !payload || !container) return;

      const generation = this.authQrRenderGeneration;
      const isCurrent = () =>
        generation === this.authQrRenderGeneration &&
        this.authPromptData === state &&
        this.viewState === 'auth-prompt' &&
        container ===
          this.getOverlayRoot()?.querySelector<HTMLElement>('.auth-prompt-qr-container');

      try {
        const qrCode = await this.createQRCode(payload);
        if (!isCurrent()) return;
        replaceViewChildren(container);
        qrCode.append(container);
        setQRCodeSvgRendering(container);
        const svg = container.querySelector('svg');
        svg?.setAttribute('role', 'img');
        svg?.setAttribute('aria-label', 'Authentication QR code');
      } catch (error) {
        if (!isCurrent()) return;
        logger.warn('Failed to generate authentication QR code:', error);
        const message = document.createElement('p');
        message.className = 'qr-loading';
        message.textContent = 'Failed to generate QR code';
        replaceViewChildren(container, message);
      }
    }

    /**
     * Show the configured social-login methods without exposing their adapter
     * rows in the main wallet list.
     */
    public showSocialLoginList(): void {
      const manager = this.walletManager;
      if (!manager || !this.hasAvailableSocialLogin(manager)) return;
      this.cancelLoginMethodSelection();
      this.clearWalletAvailabilityTimer();
      this.invalidateSocialDiscovery();
      const generation = this.socialDiscoveryGeneration;
      for (const wallet of this.getAvailableLoginAdapters(manager)) {
        this.socialDiscoveryPending.add(wallet.id);
      }
      this.viewState = 'social-login';
      this.render();
      this.discoverSocialLogins(manager, generation);
    }

    /**
     * Set the account balance to display in the account modal
     */
    setAccountBalance(balance: string) {
      this.accountBalance = balance;
      this.render();
    }

    /**
     * Get the current account balance
     */
    getAccountBalance(): string | null {
      return this.accountBalance;
    }

    /**
     * Pre-initialize WalletConnect when modal opens to reduce loading time
     * Based on ConnectKit's eager initialization pattern
     */
    private async preInitializeWalletConnect() {
      const manager = this.walletManager;
      if (!manager || !this.isOpen) return;
      const managerGeneration = this.managerGeneration;
      const openGeneration = this.openGeneration;
      const preInitializationGeneration = ++this.preInitializationGeneration;

      // Find WalletConnect adapter
      const walletConnectAdapter = manager.wallets.find((w) => w.id === 'walletconnect');

      if (
        !walletConnectAdapter ||
        !isAdapterConfigured(walletConnectAdapter) ||
        !supportsPreInitialize(walletConnectAdapter)
      )
        return;

      // Never pre-initialize an adapter that already owns the manager's live
      // session. Closing the UI should only clean up resources initialized by
      // this connector, not an application-owned WalletConnect session.
      if (
        manager.wallet === walletConnectAdapter ||
        manager.connectingWallet === walletConnectAdapter
      )
        return;

      this.preInitializationAdapter = walletConnectAdapter;
      this.preInitializationManager = manager;

      try {
        logger.debug('Pre-initializing WalletConnect...');

        const network = manager.defaultNetwork;

        await walletConnectAdapter.preInitialize(network, (uri) => {
          if (
            !this.isOpen ||
            preInitializationGeneration !== this.preInitializationGeneration ||
            managerGeneration !== this.managerGeneration ||
            openGeneration !== this.openGeneration ||
            manager !== this.walletManager
          ) {
            return;
          }
          logger.debug('Pre-generating QR code...');
          this.preGenerateQRCode(uri);
        });
      } catch (error) {
        if (preInitializationGeneration === this.preInitializationGeneration) {
          logger.warn('Failed to pre-initialize WalletConnect:', error);
        }
        // Silent failure - connection will initialize on demand if this fails
      }
    }

    private invalidateWalletConnectPreInitialization(disconnectAdapter: boolean): void {
      this.preInitializationGeneration += 1;
      this.preGeneratedURI = null;
      this.preGeneratedQRCode = null;
      const adapter = this.preInitializationAdapter;
      const manager = this.preInitializationManager;
      this.preInitializationAdapter = null;
      this.preInitializationManager = null;
      if (
        disconnectAdapter &&
        adapter &&
        manager &&
        manager.wallet !== adapter &&
        manager.connectingWallet !== adapter
      ) {
        void adapter.disconnect().catch((error) => {
          logger.warn('Failed to cancel WalletConnect pre-initialization:', error);
        });
      }
    }

    /**
     * Pre-generate QR code to have it ready when user clicks WalletConnect
     */
    private async preGenerateQRCode(uri: string) {
      try {
        this.preGeneratedURI = uri;
        this.preGeneratedQRCode = null;

        // Get wallet icon for embedding
        const wallet = this.walletManager?.wallets.find((w) => w.id === 'walletconnect');

        const generation = this.preInitializationGeneration;
        const qrCode = await this.createQRCode(uri, wallet?.icon);
        if (generation !== this.preInitializationGeneration || this.preGeneratedURI !== uri) return;
        this.preGeneratedQRCode = qrCode;
        logger.debug('QR code pre-generated successfully');
      } catch (error) {
        logger.warn('Failed to pre-generate QR code:', error);
        // Silent failure - QR will be generated on demand if this fails
      }
    }

    private async createQRCode(uri: string, icon?: string): Promise<QRCodeStyling> {
      const image = getSafeImageUrl(icon) ?? undefined;
      const qrCode = new QRCodeStyling({
        width: QR_CONFIG.SIZE,
        height: QR_CONFIG.SIZE,
        type: 'svg',
        data: uri,
        image,
        margin: QR_CONFIG.MARGIN,
        qrOptions: {
          errorCorrectionLevel: QR_CONFIG.ERROR_CORRECTION_LEVEL,
        },
        dotsOptions: {
          type: QR_CONFIG.DOT_TYPE,
          color: QR_CONFIG.DOT_COLOR,
        },
        backgroundOptions: {
          color: QR_CONFIG.BACKGROUND_COLOR,
        },
        imageOptions: {
          crossOrigin: 'anonymous',
          saveAsBlob: false,
          margin: QR_CONFIG.IMAGE_MARGIN,
          imageSize: QR_CONFIG.IMAGE_SIZE,
        },
      });
      if (image) {
        const ready = await withTimeout(
          async () => !!(await qrCode.getRawData('svg')),
          TIMINGS.QR_LOGO_TIMEOUT,
          false
        );
        if (!ready) {
          // A stalled image must not hold up pairing. Rebuild all modules without a logo.
          return this.createQRCode(uri);
        }
      } else {
        await qrCode.getRawData('svg');
      }
      return qrCode;
    }

    private walletService: WalletService | undefined;
    private eventHandler: EventHandler | undefined;

    /**
     * Show QR code view
     */
    public showQRCodeView(walletId: string, uri?: string) {
      this.clearAuthPromptState(false);
      this.clearQRRenderTimer();
      this.clearWalletAvailabilityTimer();
      this.viewState = 'qr';
      this.qrCodeData = { walletId, uri: uri || '' };
      this.loadingData = null;
      this.errorData = null;
      this.accountSelectionData = null;
      this.render();
    }

    /**
     * Show loading view
     */
    public showLoadingView(walletId: string, walletName: string, walletIcon?: string) {
      this.clearAuthPromptState(false);
      this.clearWalletAvailabilityTimer();
      this.viewState = 'loading';
      this.loadingData = { walletId, walletName, walletIcon };
      this.qrCodeData = null;
      this.errorData = null;
      this.accountSelectionData = null;
      this.render();
    }

    /**
     * Show error view
     */
    public showErrorView(walletId: string, walletName: string, error: Error) {
      this.clearAuthPromptState(false);
      this.clearWalletAvailabilityTimer();
      this.viewState = 'error';
      this.errorData = { walletId, walletName, error };
      this.qrCodeData = null;
      this.loadingData = null;
      this.accountSelectionData = null;
      this.render();
    }

    /**
     * Show wallet list view
     */
    public showWalletList() {
      this.cancelLoginMethodSelection();
      this.cancelAuthPrompt();
      this.invalidateSocialDiscovery();
      this.clearQRRenderTimer();
      const cancelledAttempt = this.cancelPendingConnection();
      this.invalidateWalletConnectPreInitialization(
        !this.managerOwnsPreInitializationTeardown(cancelledAttempt)
      );
      this.viewState = 'list';
      this.qrCodeData = null;
      this.loadingData = null;
      this.errorData = null;
      this.accountSelectionData = null;
      this.render();

      if (this.isOpen) void this.refreshWalletAvailability();

      // Returning to the wallet list cancels the current connection flow while
      // keeping the modal open. Emit a distinct public settlement event so
      // framework integrations can clear their attempt state without treating
      // the still-open modal as closed.
      if (cancelledAttempt) {
        this.dispatchEvent(
          new CustomEvent('cancelled', {
            detail: {
              reason: 'wallet-list',
              connectionAttemptId: cancelledAttempt.connectionAttemptId,
            },
          })
        );
      }
    }

    private cancelPendingConnection(): CancelledConnectionAttempt | null {
      const cancelledAttempt = this.walletService?.cancelPendingWork() ?? null;
      // Only an attempt in flight is cancelled. Disconnecting an idle manager
      // would end a session it kept for a later reconnect, although the user
      // only closed or navigated the modal.
      const manager = this.walletManager;
      if (!manager || manager.connected || !manager.connectingWallet) return cancelledAttempt;

      void manager.disconnect().catch((error) => {
        logger.warn('Failed to cancel pending wallet connection:', error);
      });
      return cancelledAttempt;
    }

    private managerOwnsPreInitializationTeardown(
      cancelledAttempt: CancelledConnectionAttempt | null
    ): boolean {
      return Boolean(
        (cancelledAttempt?.managerConnectionStarted &&
          cancelledAttempt.walletId === this.preInitializationAdapter?.id) ||
        (this.preInitializationManager &&
          (this.preInitializationManager.wallet === this.preInitializationAdapter ||
            this.preInitializationManager.connectingWallet === this.preInitializationAdapter))
      );
    }

    /**
     * Show account selection view
     */
    public showAccountSelectionView(
      walletId: string,
      walletName: string,
      walletIcon: string | undefined,
      accounts: LedgerAccount[]
    ) {
      this.clearAuthPromptState(false);
      this.clearWalletAvailabilityTimer();
      this.viewState = 'account-selection';
      this.accountSelectionData = { walletId, walletName, walletIcon, accounts };
      this.qrCodeData = null;
      this.loadingData = null;
      this.errorData = null;
      this.render();
    }

    /**
     * Update QR code with URI
     * Called by wallet adapters when QR code URI is ready
     */
    public setQRCode(walletId: string, uri: string) {
      // The URI is a live pairing secret (a WalletConnect URI carries its
      // symmetric key), so it stays out of logs.
      logger.debug('setQRCode called:', { walletId, viewState: this.viewState });

      if (this.viewState === 'qr' && this.qrCodeData?.walletId === walletId) {
        this.qrCodeData.uri = uri;
        this.clearQRRenderTimer();
        const openGeneration = this.openGeneration;

        this.qrRenderTimer = setTimeout(() => {
          this.qrRenderTimer = null;
          if (
            !this.isOpen ||
            openGeneration !== this.openGeneration ||
            this.viewState !== 'qr' ||
            this.qrCodeData?.walletId !== walletId ||
            this.qrCodeData.uri !== uri
          ) {
            return;
          }
          logger.debug('Attempting to render QR code...');
          const container = this.overlayPortal?.shadowRoot?.querySelector('#qr-container');
          logger.debug('QR container found:', !!container);
          this.renderQRCode(uri);
        }, TIMINGS.QR_RENDER_DELAY);
      } else {
        logger.warn('QR code view not active or wallet mismatch', {
          viewState: this.viewState,
          expectedWallet: walletId,
          currentDataWallet: this.qrCodeData?.walletId,
        });
      }
    }

    private clearQRRenderTimer(): void {
      if (this.qrRenderTimer === null) return;
      clearTimeout(this.qrRenderTimer);
      this.qrRenderTimer = null;
    }

    private acquireBodyScroll(): void {
      if (this.bodyScrollLocked) return;
      if (bodyScrollLockCount === 0) bodyOverflowBeforeFirstLock = document.body.style.overflow;
      bodyScrollLockCount += 1;
      this.bodyScrollLocked = true;
      document.body.style.overflow = 'hidden';
    }

    private releaseBodyScroll(): void {
      if (!this.bodyScrollLocked) return;
      this.bodyScrollLocked = false;
      bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
      if (bodyScrollLockCount === 0) {
        document.body.style.overflow = bodyOverflowBeforeFirstLock;
        bodyOverflowBeforeFirstLock = '';
      }
    }

    private updateBodyScrollLock(): void {
      if (this.isOpen || this.accountModalOpen) this.acquireBodyScroll();
      else this.releaseBodyScroll();
    }

    /**
     * Render QR code using QRCodeStyling library
     * Supports both URI strings and direct image URLs (for Xaman)
     */
    private async renderQRCode(uri: string) {
      const generation = ++this.qrRenderGeneration;
      const openGeneration = this.openGeneration;
      const managerGeneration = this.managerGeneration;
      // The URI is a pairing secret or a signing link, so it stays out of logs.
      logger.debug('renderQRCode called:', { walletId: this.qrCodeData?.walletId });
      const container = this.overlayPortal?.shadowRoot?.querySelector('#qr-container');
      if (!container || !uri) {
        logger.warn('No container or URI for QR code rendering');
        return;
      }

      const isCurrent = () =>
        generation === this.qrRenderGeneration &&
        openGeneration === this.openGeneration &&
        managerGeneration === this.managerGeneration &&
        container === this.overlayPortal?.shadowRoot?.querySelector('#qr-container') &&
        this.qrCodeData?.uri === uri;

      try {
        // Check if URI is already a QR code image URL (Xaman provides PNG directly)
        if (isXamanQRImage(uri)) {
          logger.debug('Using direct QR code image from Xaman');
          const image = document.createElement('img');
          image.src = getSafeImageUrl(uri)!;
          image.alt = 'QR Code';
          image.style.width = `${SIZES.QR_CODE}px`;
          image.style.height = `${SIZES.QR_CODE}px`;
          image.style.borderRadius = `${SIZES.QR_IMAGE_BORDER_RADIUS}px`;
          image.style.display = 'block';
          replaceViewChildren(container, image);
          return;
        }

        // Check if we have a pre-generated QR code with matching URI
        if (this.preGeneratedQRCode && this.preGeneratedURI === uri) {
          logger.debug('Using pre-generated QR code - instant render!');
          replaceViewChildren(container);
          this.preGeneratedQRCode.append(container as HTMLElement);
          setQRCodeSvgRendering(container);
          return;
        }

        // Otherwise, generate modern QR code with qr-code-styling
        logger.debug('Generating modern QR code from URI');
        const wallet = this.walletManager?.wallets.find((w) => w.id === this.qrCodeData?.walletId);

        const qrCode = await this.createQRCode(uri, wallet?.icon);
        if (!isCurrent()) return;

        // Clear container and append QR code
        replaceViewChildren(container);
        qrCode.append(container as HTMLElement);
        setQRCodeSvgRendering(container);
        logger.debug('Modern QR code generated successfully');
      } catch (error) {
        if (!isCurrent()) return;
        logger.error('Failed to generate QR code:', error);
        const message = document.createElement('div');
        message.className = 'qr-loading';
        message.style.color = DEFAULT_THEME.DANGER_COLOR;
        message.textContent = 'Failed to generate QR code';
        replaceViewChildren(container, message);
      }
    }

    /**
     * Truncate address for display
     */
    private truncateAddress(
      address: string,
      chars: number = ADDRESS_DISPLAY.TRUNCATE_CHARS_DEFAULT
    ): string {
      if (address.length <= chars * 2) return address;
      return `${address.substring(0, chars)}...${address.substring(address.length - chars)}`;
    }

    /**
     * Generate a deterministic gradient from wallet address
     * Creates a unique color pair based on the address hash
     */
    private generateGradientFromAddress(address: string): { color1: string; color2: string } {
      // Simple hash function to convert address to number
      let hash = 0;
      for (let i = 0; i < address.length; i++) {
        const char = address.charCodeAt(i);
        hash = (hash << 5) - hash + char;
        hash = hash & hash; // Convert to 32bit integer
      }

      // Generate two colors from the hash
      const hue1 = Math.abs(hash % GRADIENT.HUE_MAX_DEGREES);
      const hue2 = (hue1 + GRADIENT.HUE_OFFSET_DEGREES) % GRADIENT.HUE_MAX_DEGREES;

      const color1 = `hsl(${hue1}, ${GRADIENT.SATURATION_PERCENT}%, ${GRADIENT.LIGHTNESS_PERCENT}%)`;
      const color2 = `hsl(${hue2}, ${GRADIENT.SATURATION_PERCENT}%, ${GRADIENT.LIGHTNESS_PERCENT}%)`;

      return { color1, color2 };
    }

    /**
     * Render the component
     */
    private render() {
      this.clearModalHeightFrame();
      // A render unrelated to the prompt the user is answering (an attribute or
      // account change) keeps it in place: rebuilding it would discard a solved
      // CAPTCHA and regenerate its QR code.
      const authPrompt =
        this.isOpen && this.viewState === 'auth-prompt' ? this.authPromptData : null;
      const keepAuthPrompt = authPrompt !== null && authPrompt === this.renderedAuthPrompt;
      this.renderedAuthPrompt = authPrompt;
      if (!keepAuthPrompt) {
        this.clearCaptchaWidget();
        this.authQrRenderGeneration += 1;
      }
      // Capture current modal height before re-rendering
      const existingModal = this.overlayPortal?.shadowRoot?.querySelector(
        '.modal'
      ) as HTMLElement | null;
      if (existingModal) {
        this.previousModalHeight = existingModal.offsetHeight;
      }

      this.primaryWalletId = this.getAttribute('primary-wallet');

      // Check connection state
      const isConnected = this.walletManager?.connected || false;
      const currentAccount = this.walletManager?.account;
      const buttonText =
        isConnected && currentAccount
          ? this.truncateAddress(currentAccount.address, ADDRESS_DISPLAY.TRUNCATE_CHARS_BUTTON)
          : 'Connect Wallet';

      // Render based on view state
      let content: DocumentFragment;
      if (this.viewState === 'qr' && this.qrCodeData) {
        const wallet = this.walletManager?.wallets.find((w) => w.id === this.qrCodeData?.walletId);
        const walletName = wallet?.name || 'Wallet';
        content = renderQRView(walletName);
      } else if (this.viewState === 'loading' && this.loadingData) {
        content = renderLoadingView(this.loadingData.walletName, this.loadingData.walletIcon);
      } else if (this.viewState === 'error' && this.errorData) {
        content = renderErrorView(this.errorData.walletName, this.errorData.error);
      } else if (this.viewState === 'account-selection' && this.accountSelectionData) {
        content = renderAccountSelectionView(
          this.accountSelectionData.walletName,
          this.accountSelectionData.walletIcon,
          this.accountSelectionData.accounts
        );
      } else if (this.viewState === 'auth-prompt' && this.authPromptData) {
        const authPromptState = this.authPromptData;
        content = renderAuthPromptView(authPromptState.prompt, {
          busy: authPromptState.busy,
          error: authPromptState.error ?? undefined,
          values: authPromptState.values,
          submitLocked: authPromptState.approvalLocked,
          onValueChange: (name, value) => {
            if (this.authPromptData === authPromptState) {
              authPromptState.values[name] = value;
            }
          },
        });
      } else if (this.viewState === 'social-login') {
        content = this.createSocialLoginView();
      } else {
        content = this.createWalletListView();
      }

      const overlayClass = this.isFirstOpen ? 'overlay fade-in' : 'overlay';
      const modalClass = this.isFirstOpen ? 'modal slide-up' : 'modal';

      // Set flag to false after first render
      if (this.isFirstOpen) {
        this.isFirstOpen = false;
      }

      // The launcher is optional: headless consumers keep the host mounted for
      // the body portals while opening it from their own controls.
      const shadowChildren: Node[] = [createMainStyleElement(this.nonce)];
      if (!this.headless) {
        const connectButton = document.createElement('button');
        connectButton.className = 'connect-button';
        connectButton.id = 'connect-wallet-button';
        connectButton.setAttribute('part', WALLET_CONNECTOR_PARTS.connector.connectButton);
        connectButton.textContent = buttonText;
        shadowChildren.push(connectButton);
      }
      replaceViewChildren(this.shadow, ...shadowChildren);

      // Wallet connection overlay — rendered in a portal on document.body to guarantee
      // position: fixed is always relative to the viewport (not a transformed ancestor)
      if (keepAuthPrompt) {
        this.ensureOverlayPortal();
      } else if (this.isOpen) {
        const overlayRoot = this.ensureOverlayPortal();
        const overlay = document.createElement('div');
        overlay.className = overlayClass;
        overlay.setAttribute('part', WALLET_CONNECTOR_PARTS.walletModal.overlay);
        const modal = document.createElement('div');
        modal.className = modalClass;
        modal.setAttribute('part', WALLET_CONNECTOR_PARTS.walletModal.modal);
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'wallet-dialog-title');
        modal.tabIndex = -1;
        modal.append(content);
        const attribution = this.createLoginAttribution();
        if (attribution) modal.append(attribution);
        overlay.append(modal);
        replaceViewChildren(overlayRoot, createMainStyleElement(this.nonce), overlay);
      } else if (this.overlayPortal) {
        replaceViewChildren(this.overlayPortal.shadowRoot!);
      }

      // Account modal — same portal approach
      if (this.accountModalOpen) {
        const accountRoot = this.ensureAccountModalPortal();
        const accountModal = renderAccountModal(
          this.walletManager?.account ?? null,
          this.accountBalance,
          this.truncateAddress.bind(this),
          this.generateGradientFromAddress.bind(this)
        );
        replaceViewChildren(accountRoot, createMainStyleElement(this.nonce), accountModal);
      } else if (this.accountModalPortal) {
        replaceViewChildren(this.accountModalPortal.shadowRoot!);
      }

      this.eventHandler?.attachEventListeners();
      if (this.isOpen) this.ensureDialogFocus('wallet');
      if (this.accountModalOpen) this.ensureDialogFocus('account');
      if (authPrompt && !keepAuthPrompt) {
        void this.mountCaptchaWidget();
        void this.mountAuthPromptQRCode();
      }

      // Only measure the modal produced by this render; older callbacks can measure
      // a height that a newer transition has temporarily pinned to the previous view.
      const renderedModal = this.overlayPortal?.shadowRoot?.querySelector('.modal');
      requestAnimationFrame(() => {
        if (renderedModal === this.overlayPortal?.shadowRoot?.querySelector('.modal')) {
          this.updateModalHeight();
        }
      });
    }

    private clearModalHeightFrame(): void {
      if (this.modalHeightFrame === null) return;
      cancelAnimationFrame(this.modalHeightFrame);
      this.modalHeightFrame = null;
    }

    /**
     * Update modal height with smooth transition
     */
    private updateModalHeight() {
      const modal = this.overlayPortal?.shadowRoot?.querySelector('.modal') as HTMLElement | null;
      if (!modal) return;

      // Use the stored previous height
      const oldHeight = this.previousModalHeight;

      // Measure new content height (modal is currently auto)
      const newHeight = modal.offsetHeight;

      // If heights are different and we have a valid old height, animate the transition
      if (oldHeight > 0 && newHeight > 0 && oldHeight !== newHeight) {
        // Set old height explicitly
        modal.style.height = `${oldHeight}px`;

        // Force reflow to apply the old height
        void modal.offsetHeight;

        // Transition to new height
        this.modalHeightFrame = requestAnimationFrame(() => {
          this.modalHeightFrame = null;
          modal.style.height = `${newHeight}px`;
        });
      }

      // Store current height for next transition
      this.previousModalHeight = newHeight;
    }

    private captureFocusReturnTarget(): FocusReturnTarget | null {
      let root: Document | ShadowRoot = document;
      let activeElement = root.activeElement;

      while (activeElement instanceof HTMLElement && activeElement.shadowRoot?.activeElement) {
        root = activeElement.shadowRoot;
        activeElement = root.activeElement;
      }

      if (
        !(activeElement instanceof HTMLElement) ||
        activeElement === document.body ||
        activeElement === document.documentElement
      ) {
        return null;
      }

      return {
        element: activeElement,
        root,
        id: activeElement.id || null,
      };
    }

    private restoreFocus(target: FocusReturnTarget | null): void {
      if (!target) return;

      const replacement = target.id ? target.root.getElementById(target.id) : null;
      const element = target.element.isConnected ? target.element : replacement;
      if (element?.isConnected) element.focus();
    }

    private getDialog(dialog: 'wallet' | 'account'): HTMLElement | null {
      const root = dialog === 'wallet' ? this.getOverlayRoot() : this.getAccountModalRoot();
      return root?.querySelector<HTMLElement>('[role="dialog"]') ?? null;
    }

    private getDialogFocusables(dialog: HTMLElement): HTMLElement[] {
      return Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
    }

    private ensureDialogFocus(dialogType: 'wallet' | 'account'): void {
      const dialog = this.getDialog(dialogType);
      if (!dialog) return;

      const root = dialog.getRootNode() as ShadowRoot;
      if (root.activeElement && dialog.contains(root.activeElement)) return;

      const authField =
        this.viewState === 'auth-prompt'
          ? dialog.querySelector<HTMLInputElement>('[data-auth-field]:not([disabled])')
          : null;
      (authField ?? this.getDialogFocusables(dialog)[0] ?? dialog).focus();
    }

    public handleDialogKeyDown(dialogType: 'wallet' | 'account', event: KeyboardEvent): void {
      const dialog = this.getDialog(dialogType);
      if (!dialog) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (dialogType === 'wallet') this.close();
        else this.closeAccountModal();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusableElements = this.getDialogFocusables(dialog);
      if (focusableElements.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const root = dialog.getRootNode() as ShadowRoot;
      const activeElement = root.activeElement;
      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];
      const shouldWrapBackward = event.shiftKey && activeElement === firstElement;
      const shouldWrapForward = !event.shiftKey && activeElement === lastElement;
      const focusIsOutsideDialog = !activeElement || !dialog.contains(activeElement);

      if (shouldWrapBackward || shouldWrapForward || focusIsOutsideDialog) {
        event.preventDefault();
        if (event.shiftKey) lastElement.focus();
        else firstElement.focus();
      }
    }
  }

  // Assign the class to the export variable
  WalletConnectorElement = WalletConnectorElementImpl;
}

// Export the class (will be null on server, defined on client)
export { WalletConnectorElement };
