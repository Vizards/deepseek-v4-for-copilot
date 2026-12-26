import vscode from 'vscode';
import { AuthManager } from '../auth';
import { DeepSeekClient } from '../client';
import {
	getApiModelId,
	getBaseUrl,
	getInlineCompletionSettings,
	getRequestHeaders,
	getUserId,
} from '../config';
import { MODELS } from '../consts';
import { logger } from '../logger';
import type { DeepSeekMessage, ModelDefinition } from '../types';

/** Maximum number of characters sent before the cursor. */
const MAX_PREFIX_CHARS = 4000;
/** Maximum number of characters sent after the cursor. */
const MAX_SUFFIX_CHARS = 2000;
/** Maximum size of a returned inline completion suggestion. */
const MAX_COMPLETION_LINES = 10;
const MAX_COMPLETION_CHARS = 1000;

const INLINE_COMPLETION_SELECTOR: vscode.DocumentSelector = [
	{ scheme: 'file' },
	{ scheme: 'untitled' },
	{ scheme: 'vscode-notebook-cell' },
	{ scheme: 'vscode-userdata' },
];

const INLINE_COMPLETION_SYSTEM_PROMPT = [
	'You are an inline code completion engine for a code editor.',
	'Complete the code at the cursor position using the surrounding context.',
	'Return only the exact text to insert at the cursor.',
	'Do not include explanations, markdown code fences, or repeat code that appears in the context.',
	'If nothing useful can be completed, return an empty response.',
].join(' ');

/**
 * DeepSeek inline completion provider.
 *
 * Uses a non-streaming chat completion request with the code before and after
 * the cursor and returns a single suggestion. All errors are swallowed so
 * failed requests never disrupt typing.
 */
export class DeepSeekInlineCompletionProvider implements vscode.InlineCompletionItemProvider {
	constructor(private readonly authManager: AuthManager) {}

	async provideInlineCompletionItems(
		document: vscode.TextDocument,
		position: vscode.Position,
		_context: vscode.InlineCompletionContext,
		token: vscode.CancellationToken,
	): Promise<vscode.InlineCompletionItem[]> {
		const settings = getInlineCompletionSettings();
		if (!settings.enabled || token.isCancellationRequested) {
			return [];
		}

		const apiKey = await this.authManager.getApiKey();
		if (!apiKey || token.isCancellationRequested) {
			return [];
		}

		// VS Code cancels the previous provider call on every keystroke, so
		// waiting here acts as a debounce without extra timers or state.
		await delay(settings.debounceMs, token);
		if (token.isCancellationRequested) {
			return [];
		}

		const text = document.getText();
		const offset = document.offsetAt(position);
		const prefix = text.slice(Math.max(0, offset - MAX_PREFIX_CHARS), offset);
		const suffix = text.slice(offset, Math.min(text.length, offset + MAX_SUFFIX_CHARS));

		const model = resolveCompletionModel(settings.model);
		const userId = getUserId();
		const messages: DeepSeekMessage[] = [
			{ role: 'system', content: INLINE_COMPLETION_SYSTEM_PROMPT },
			{
				role: 'user',
				content: buildInlineCompletionPrompt(document.languageId, prefix, suffix),
			},
		];
		const client = new DeepSeekClient(getBaseUrl(), apiKey, getRequestHeaders());

		try {
			const completion = await client.completeChat(
				{
					model: getApiModelId(model.id),
					...(userId ? { user_id: userId } : {}),
					messages,
					stream: false,
					temperature: 0,
					max_tokens: settings.maxTokens,
					...(model.requiresThinkingParam ? { thinking: { type: 'disabled' as const } } : {}),
				},
				token,
			);
			if (token.isCancellationRequested) {
				return [];
			}

			const insertText = sanitizeInlineCompletion(completion);
			if (!insertText) {
				return [];
			}
			const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
			return [
				new vscode.InlineCompletionItem(
					insertText.replaceAll('\n', eol),
					new vscode.Range(position, position),
				),
			];
		} catch (error) {
			if (!token.isCancellationRequested) {
				logger.warn('Inline completion request failed', error);
			}
			return [];
		}
	}
}

export function registerInlineCompletion(context: vscode.ExtensionContext): vscode.Disposable {
	const provider = new DeepSeekInlineCompletionProvider(new AuthManager(context));
	const registration = vscode.languages.registerInlineCompletionItemProvider(
		INLINE_COMPLETION_SELECTOR,
		provider,
	);
	context.subscriptions.push(registration);
	return registration;
}

export function buildInlineCompletionPrompt(
	languageId: string,
	prefix: string,
	suffix: string,
): string {
	return [
		`Programming language: ${languageId}`,
		'',
		'<context_before>',
		prefix,
		'</context_before>',
		'<context_after>',
		suffix,
		'</context_after>',
		'',
		'Return only the code to insert between <context_before> and <context_after>.',
	].join('\n');
}

/**
 * Clean up a raw model response: normalize line endings, unwrap a single
 * markdown code fence, enforce size limits, and drop empty suggestions.
 */
export function sanitizeInlineCompletion(raw: string): string {
	let text = raw.replace(/\r\n?/gu, '\n');
	const fenced = /^\s*```[^\n]*\n([\s\S]*?)\n```\s*$/u.exec(text);
	if (fenced) {
		text = fenced[1];
	}

	const lines = text.split('\n');
	if (lines.length > MAX_COMPLETION_LINES) {
		text = lines.slice(0, MAX_COMPLETION_LINES).join('\n');
	}
	if (text.length > MAX_COMPLETION_CHARS) {
		text = text.slice(0, MAX_COMPLETION_CHARS);
	}

	text = text.trimEnd();
	return text.trim() ? text : '';
}

function resolveCompletionModel(modelId: string): ModelDefinition {
	return MODELS.find((model) => model.id === modelId) ?? MODELS[0];
}

function delay(ms: number, token: vscode.CancellationToken): Promise<void> {
	if (ms <= 0 || token.isCancellationRequested) {
		return Promise.resolve();
	}
	return new Promise((resolve) => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let cancelListener: vscode.Disposable | undefined;
		const finish = (): void => {
			if (settled) {
				return;
			}
			settled = true;
			if (timer) {
				clearTimeout(timer);
			}
			cancelListener?.dispose();
			resolve();
		};
		timer = setTimeout(finish, ms);
		cancelListener = token.onCancellationRequested(finish);
	});
}
