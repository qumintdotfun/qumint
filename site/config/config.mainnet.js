// Qumint site settings: mainnet (qumint.fun).
// rpc: a mainnet RPC URL. Public RPC blocks most browser traffic, so use your own
// provider key here and restrict it to your domain in the provider's dashboard.
window.QUMINT_CONFIG = {
  network: 'mainnet',
  rpc: 'https://mainnet.helius-rpc.com/?api-key=YOUR_KEY',
  program: 'A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ',
  // token: the QUMINT token mint ('' hides the token page).
  token: '6FZFK8MSmgfdrAjt7EhTVAZ5AKaeetbheQ6LyBHBHNSM',
  // flywheel page: Quantum Quackers collection + the public fee wallets.
  flywheel: { quackers: 'A6WrUf3uBVtE2pPL6nVtxGZMDCLYrUctFed6D9WZqnYz', treasury: '3NhDge1oQ4xvCo5mubrCSDfTp6kFVNaUrp9bEQVGTs4n', buyback: 'C9zBkD1bQbX4WXZNkLsd2Sh8FwyKgNXUv5rjJ8qfsdCz', marketing: '9z4kjbdGgc5hLdHPo8PBddYWLWgpFoq9txe3AsPK7uYz' },
  // hide: test launches kept off the public lists.
  hide: { creators: ['2pB3srkHC7nXSuGR63geu8a3wBw65d8p9QygL4jbATnp'], collections: [] },
  // launchers: if non-empty, only these wallets get the launch form and only their launches are listed.
  launchers: [],
  // features.setPrice: creators can lower a live mint's price (never raise it).
  features: { setPrice: true },
  // tokenFeatures: Seal Vault page + vault fee discount (needs the on-chain TokenConfig).
  tokenFeatures: true,
};
