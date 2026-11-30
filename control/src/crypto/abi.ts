/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The contract interfaces the rails speak, in human-readable form for viem: ERC-20 (EIP-20),
 * ERC-4626 (EIP-4626), and the ERC-4337 EntryPoint's `UserOperationEvent`, whose signature is the
 * same in EntryPoint v0.6, v0.7, and v0.8.
 * @module
 */
import { parseAbi } from 'viem';

/** ERC-20: balances, approvals, transfers, and the `Transfer` event. */
export const ERC20_ABI = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

/** ERC-4626: the vault's asset, deposits, exits, and what shares are worth. */
export const ERC4626_ABI = parseAbi([
  'function asset() view returns (address)',
  'function balanceOf(address account) view returns (uint256)',
  'function convertToAssets(uint256 shares) view returns (uint256)',
  'function deposit(uint256 assets, address receiver) returns (uint256 shares)',
  'function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)',
  'function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)',
]);

/** The EntryPoint's record of each user operation it ran, naming the smart account that sent it. */
export const ENTRY_POINT_ABI = parseAbi([
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
]);
