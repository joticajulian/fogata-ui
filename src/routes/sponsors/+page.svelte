<script lang="ts">
	import Card from '$lib/Card.svelte';
	import Header from '$lib/Header.svelte';
	import { env, user, wallet } from '$lib/stores';
	import { SponsorsContract } from '$lib/types';
	import { balanceDisplayFormat, balanceTooltipFormat, sponsorsWrite } from '$lib/utils';
	import WalletView from '$lib/WalletView.svelte';
	import { utils } from 'koilib';
	import { onDestroy, onMount } from 'svelte';

	let timer: NodeJS.Timer;
	let sponsors = new SponsorsContract($env.sponsors_address);
	let claimAmount = BigInt(0);
	let claimInput = "0";
	let claimInputValid = true;

	onMount(async () => {
		load();
		timer = setInterval(() => {
			load();
		}, 15000);
	});
	onDestroy(async () => {
		clearInterval(timer);
	});

	async function load() {
		sponsors.refresh().then(() => {
			sponsors = sponsors;
		});
		if ($user.address) {
			$wallet.loadBalances($user.address).then(() => {
				$wallet = $wallet;
			});
		}
	}

	function parseClaimInput(raw: string): bigint | null {
		const normalized = raw.trim().replace(/,/g, "");
		if (!normalized || !/^\d+(\.\d+)?$/.test(normalized)) { return null; }
		try {
			return BigInt(utils.parseUnits(normalized, 8));
		} catch {
			return null;
		}
	}

	function onClaimInput(event: Event) {
		claimInput = (event.currentTarget as HTMLInputElement).value;
		const parsed = parseClaimInput(claimInput);
		claimInputValid = parsed !== null;
		claimAmount = parsed ?? BigInt(0);
	}

	function setMaxClaim() {
		claimAmount = vaporBalance;
		claimInput = utils.formatUnits(vaporBalance, 8);
		claimInputValid = true;
	}

	const claimKoin = async (): Promise<any> => {
		if (!canClaim) { return; }
		const params = {
			from: $user.address,
			value: claimAmount.toString(),
		};
		const transaction = await sponsorsWrite("claim", params, "Vapor claim");
		transaction?.wait("byBlock", 30000).then(() => {
			claimAmount = BigInt(0);
			claimInput = "0";
			load();
		}).catch(() => {});
	}

	$: vaporBalance = BigInt($wallet.balances.vapor || 0);
	$: amountExceedsBalance = Boolean($user.address) && claimInputValid && claimAmount > vaporBalance;
	$: canClaim = Boolean($user.address) && claimInputValid && claimAmount > BigInt(0) && claimAmount <= vaporBalance;
</script>

<svelte:head>
	<title>Claim Vapor</title>
	<meta name="description" content="Claim KOIN for remaining Vapor tokens" />
</svelte:head>

<div class="px-4">
	<Header pool={null} />
	<section class="grid grid-cols-1 gap-4 lg:gap-8 max-w-[1300px] mx-auto pt-20">

		<Card>
			<h1 class="text-3xl sm:text-4xl mt-4 text-center font-semibold">Claim KOIN for Vapor</h1>
			<p class="text-sm text-center max-w-2xl mt-6 mx-auto opacity-80">
				The Sponsors program is no longer active. It has been replaced by the <a class="link" href="https://kfs.koinscan.com/" target="_blank" rel="noopener">Koinos Fund System</a>, which is funded by the blockchain itself and serves the same purpose of supporting the Koinos community.
			</p>
			<p class="text-sm text-center max-w-2xl mt-4 mx-auto opacity-80">
				If you still hold Vapor, you can claim it here to recover the KOIN that was contributed.
			</p>

			{#if $user.address}
				<h2 class="text-5xl sm:text-6xl lg:text-[70px] mt-10 text-center font-semibold">
					<span class="tooltip tooltip-secondary" data-tip="{balanceTooltipFormat(vaporBalance)} VAPOR">
						{balanceTooltipFormat(vaporBalance)}
					</span>
				</h2>
				<div class="text-sm text-center max-w-2xl mt-4 mx-auto opacity-75">Your Vapor</div>
			{:else}
				<h2 class="text-3xl sm:text-4xl mt-10 text-center font-semibold">Connect your wallet</h2>
				<div class="text-sm text-center max-w-2xl mt-4 mx-auto opacity-75">Your Vapor balance will appear here.</div>
			{/if}

			<div class="flex justify-around gap-4 mt-10 flex-1">
				<div class="form-control flex-1 max-w-md">
					<label class="label" for="claim-vapor-amount"><span class="label-text">Enter amount of Vapor to claim</span></label>
					<div class="flex items-center">
						<input
							id="claim-vapor-amount"
							bind:value={claimInput}
							on:input={onClaimInput}
							type="text"
							inputmode="decimal"
							placeholder="0"
							class="input input-bordered input-primary min-w-[150px] flex-1"
							class:input-error={!claimInputValid || amountExceedsBalance}
						/>
						<button on:click={setMaxClaim} disabled={!$user.address || vaporBalance <= BigInt(0)} class="btn btn-ghost ml-2">Max</button>
						<button on:click={claimKoin} disabled={!canClaim} class="btn btn-primary ml-2">Claim</button>
					</div>
					{#if !$user.address}
						<div class="label"><span class="label-text-alt">Connect your wallet to claim.</span></div>
					{:else if !claimInputValid}
						<div class="label"><span class="label-text-alt text-error">Enter a valid Vapor amount.</span></div>
					{:else if amountExceedsBalance}
						<div class="label"><span class="label-text-alt text-error">Amount exceeds your available Vapor ({balanceTooltipFormat(vaporBalance)}).</span></div>
					{:else}
						<div class="label"><span class="label-text-alt">Available: {balanceTooltipFormat(vaporBalance)} VAPOR</span></div>
					{/if}
				</div>
			</div>

			<div class="mt-10 text-center text-sm opacity-70">
				<div>
					KOIN still held by the contract:
					<span class="tooltip" data-tip="{balanceTooltipFormat(sponsors.wallet.balances.koin)} KOIN">{(sponsors.loaded)? balanceDisplayFormat(sponsors.wallet.balances.koin) : " "}</span>
				</div>
				<div class="mt-1">
					Remaining Vapor supply:
					<span class="tooltip" data-tip="{balanceTooltipFormat(sponsors.totalSupply)} VAPOR">{(sponsors.loaded)? balanceDisplayFormat(sponsors.totalSupply) : " "}</span>
				</div>
			</div>

			<div class="flex justify-center mt-10">
				<WalletView wallet={$wallet} connected="{!!$user.address}" title="Your wallet:" />
			</div>
		</Card>

	</section>

</div>


<style>
</style>
