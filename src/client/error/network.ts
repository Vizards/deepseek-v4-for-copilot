import { t } from '../../i18n';
import { safeStringify } from '../../json';
import { MAX_DIAGNOSTIC_FIELD_LENGTH, NETWORK_ERROR_CATEGORY_BY_CODE } from '../consts';
import type { NetworkErrorCategory } from '../types';

export interface NetworkErrorCauseInfo {
	code?: string;
	name?: string;
	message?: string;
	address?: string;
	port?: number;
	value: string;
}

export function getNetworkErrorCauseInfo(error: Error): NetworkErrorCauseInfo | undefined {
	const cause = (error as Error & { cause?: unknown }).cause;
	if (!cause) {
		return undefined;
	}

	if (cause instanceof Error) {
		const value = {
			name: cause.name,
			message: cause.message,
			...Object.fromEntries(Object.entries(cause)),
		};
		return {
			code: getStringProperty(value, 'code'),
			name: cause.name,
			message:
				cause.message && cause.message !== error.message
					? truncateSingleLine(cause.message)
					: undefined,
			address: getNetworkErrorAddress(value),
			port: getNetworkErrorPort(value),
			value: stringifyDiagnosticCause(value),
		};
	}

	if (typeof cause === 'object') {
		return {
			code: getStringProperty(cause, 'code'),
			name: getStringProperty(cause, 'name'),
			message: truncateOptional(getStringProperty(cause, 'message')),
			address: getNetworkErrorAddress(cause),
			port: getNetworkErrorPort(cause),
			value: stringifyDiagnosticCause(cause),
		};
	}

	return { message: truncateSingleLine(String(cause)), value: safeStringify(String(cause)) };
}

export function getNetworkErrorCode(info: NetworkErrorCauseInfo | undefined): string | undefined {
	return info?.code ?? info?.name;
}

export function getNetworkErrorMessage(
	code: string | undefined,
	causeInfo?: NetworkErrorCauseInfo,
): string {
	const summary = getNetworkErrorCategoryMessage(code ?? 'UNKNOWN');
	const target = getNetworkErrorTarget(causeInfo);
	if (!target) {
		return summary;
	}

	const parts = [summary, t('error.network.target', target)];
	// A loopback target means the request never left the machine: usually a proxy or local
	// gateway that stopped listening, which the generic proxy wording does not convey.
	if (isLoopbackNetworkTarget(causeInfo)) {
		parts.push(t('error.network.loopbackTargetHint'));
	}
	return parts.join(' ');
}

function getNetworkErrorCategoryMessage(errorCode: string): string {
	switch (getNetworkErrorCategory(errorCode)) {
		case 'dns':
			return t('error.network.dns', errorCode);
		case 'unreachable':
			return t('error.network.unreachable', errorCode);
		case 'interrupted':
			return t('error.network.interrupted', errorCode);
		case 'timeout':
			return t('error.network.timeout', errorCode);
		case 'tls':
			return t('error.network.tls', errorCode);
		case 'aborted':
			return t('error.network.aborted', errorCode);
		case 'protocol':
			return t('error.network.protocol', errorCode);
		case 'configuration':
			return t('error.network.configuration', errorCode);
		case 'generic':
			return t('error.network.generic', errorCode);
	}
}

export function getNetworkErrorCategory(code: string | undefined): NetworkErrorCategory {
	if (!code) {
		return 'generic';
	}

	if (isKnownNetworkErrorCode(code)) {
		return NETWORK_ERROR_CATEGORY_BY_CODE[code];
	}

	if (code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_')) {
		return 'tls';
	}

	return code.startsWith('HPE_') ? 'protocol' : 'generic';
}

function getNetworkErrorTarget(info: NetworkErrorCauseInfo | undefined): string | undefined {
	const address = info?.address;
	if (!address) {
		return undefined;
	}

	const host = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
	return info.port === undefined ? host : `${host}:${info.port}`;
}

function isLoopbackNetworkTarget(info: NetworkErrorCauseInfo | undefined): boolean {
	const address = info?.address;
	if (!address) {
		return false;
	}

	const host = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
	const normalized = host.toLowerCase();
	return (
		normalized === 'localhost' ||
		normalized === '::1' ||
		normalized === '0:0:0:0:0:0:0:1' ||
		normalized.startsWith('127.')
	);
}

function getNetworkErrorAddress(value: unknown): string | undefined {
	return (
		getStringProperty(value, 'address') ??
		getStringProperty(value, 'host') ??
		getStringProperty(value, 'hostname')
	);
}

function getNetworkErrorPort(value: unknown): number | undefined {
	const port = getObjectProperty(value, 'port');
	if (typeof port === 'number') {
		return isValidPort(port) ? port : undefined;
	}

	if (typeof port === 'string' && /^\d+$/u.test(port)) {
		const parsed = Number(port);
		return isValidPort(parsed) ? parsed : undefined;
	}

	return undefined;
}

function isValidPort(port: number): boolean {
	return Number.isInteger(port) && port > 0 && port <= 65535;
}

function isKnownNetworkErrorCode(
	code: string,
): code is keyof typeof NETWORK_ERROR_CATEGORY_BY_CODE {
	return Object.hasOwn(NETWORK_ERROR_CATEGORY_BY_CODE, code);
}

function getObjectProperty(value: unknown, key: string): unknown {
	return typeof value === 'object' && value !== null
		? (value as Record<string, unknown>)[key]
		: undefined;
}

function getStringProperty(value: unknown, key: string): string | undefined {
	const property = getObjectProperty(value, key);
	return typeof property === 'string' && property.length > 0 ? property : undefined;
}

function truncateSingleLine(value: string): string {
	const singleLine = value.replace(/\s+/gu, ' ').trim();
	return singleLine.length > MAX_DIAGNOSTIC_FIELD_LENGTH
		? `${singleLine.slice(0, MAX_DIAGNOSTIC_FIELD_LENGTH)}...`
		: singleLine;
}

function truncateOptional(value: string | undefined): string | undefined {
	return value ? truncateSingleLine(value) : undefined;
}

function stringifyDiagnosticCause(cause: unknown): string {
	try {
		return truncateSingleLine(safeStringify(cause));
	} catch {
		return safeStringify(String(cause));
	}
}
