
import { Signer, Contract, Provider, Serializer, utils, Transaction, Multicall } from "koilib";
import * as kondor from "kondor-js";
import { env, ownedPools, rcLimit, toasts, user, users, approvedPools, cachedAddresses } from "$lib/stores";
import { Pool, PoolParams, PoolState, Toast, TransactionAllowance, User, Wallet } from "$lib/types";
import { get } from "svelte/store";
import poolAbiJson from "$lib/fogata-abi.json";
import poolsAbiJson from "$lib/pools-abi.json";
import pobAbiJson from "$lib/pob-proto.json";
import sponsorsAbiJson from "$lib/sponsors-proto.json";
import type { Abi, TransactionJson, TransactionJsonWait, TransactionReceipt } from "koilib";

const MULTICALL_TESTNET_ID = "1MM9ydA8SdgXvCTH3LdQ5FS8JvHijCmGSg";
const MAX_MULTICALL_CALLS = 40;

export type MulticallRequest = {
  contractId: string;
  abi: Abi;
  method: string;
  args?: unknown;
};

export type ApyGlobals = {
  totalKoin: bigint;
  totalVhp: bigint;
  pobConsensusParams: any;
  pobMetadata: any;
};

export type RefreshPoolsOptions = {
  userAddress?: string;
  includeMana?: boolean;
  includePoolState?: boolean;
  includeUserPoolData?: boolean;
};

const decodedResult = (result: any) => {
  if (!result || result instanceof Error) { return undefined; }
  return result;
};

const uint64Value = (result: any): bigint => {
  return BigInt(decodedResult(result)?.value || 0);
};

const isComputeLimitError = (error: unknown): boolean => {
  const message = String((error as any)?.message || error || "");
  return message.includes("compute bandwidth limit exceeded") || message.includes("-1013");
};

const getRpcProvider = (): Provider => {
  const storedUser = get(user);
  const rpc = storedUser.selectedRpcUrl || storedUser.customRpc.url;
  if (!rpc) { throw new Error("No rpc"); }
  return new Provider([addHttps(rpc)]);
};

const executeMulticall = async (requests: MulticallRequest[]): Promise<any[]> => {
  const provider = getRpcProvider();
  const contractsById = new Map<string, Contract>();
  for (const request of requests) {
    if (!contractsById.has(request.contractId)) {
      contractsById.set(request.contractId, new Contract({
        id: request.contractId,
        provider,
        abi: request.abi,
      }));
    }
  }
  const multicall = new Multicall({
    provider,
    contracts: Array.from(contractsById.values()),
    ...(get(env).testnet ? { id: MULTICALL_TESTNET_ID } : {}),
  });
  for (const request of requests) {
    const contract = contractsById.get(request.contractId)!;
    await multicall.add(contract.functions[request.method], request.args ?? {});
  }
  return multicall.call();
};

const multicallChunk = async (requests: MulticallRequest[]): Promise<any[]> => {
  if (requests.length === 0) { return []; }
  try {
    return await executeMulticall(requests);
  } catch (error) {
    if (requests.length > 1 && isComputeLimitError(error)) {
      const middle = Math.ceil(requests.length / 2);
      const [left, right] = await Promise.all([
        multicallChunk(requests.slice(0, middle)),
        multicallChunk(requests.slice(middle)),
      ]);
      return [...left, ...right];
    }
    throw error;
  }
};

export const multicallRead = async (requests: MulticallRequest[]): Promise<any[]> => {
  if (requests.length === 0) { return []; }
  const chunks: MulticallRequest[][] = [];
  for (let i = 0; i < requests.length; i += MAX_MULTICALL_CALLS) {
    chunks.push(requests.slice(i, i + MAX_MULTICALL_CALLS));
  }
  const chunkResults = await Promise.all(chunks.map((chunk) => multicallChunk(chunk)));
  return chunkResults.flat();
};



// this starts with a new User object that may have new properties, then fills in properties from the existing stored object
export const updateStoredObjectFormats = () => {
   user.set({...new User(), ...get(user)});
}
export const populateOwnedPools = () => {
  let pools: Pool[] = [];
  get(user).ownedPools.forEach(poolAddress => {
    pools.push(new Pool(poolAddress));
  });
  ownedPools.set(pools);
}
export const cacheSystemContractAddresses = async () => {
  const k = await addressOfContractNamed("koin");
  const p = await addressOfContractNamed("pob");
  const v = await addressOfContractNamed("vhp");
  cachedAddresses.set({koin: k, pob: p, vhp: v});
  user.set(get(user));  // cause an update in the env since it’s derived from user (this could be cleaner)
}
const poolsFromListResult = (result: any): Pool[] => {
  let pools: Pool[] = [];
  decodedResult(result)?.value?.forEach((pool: {account: string, submission_time: string}) => {
    pools.push(new Pool(pool.account));
  });
  return pools;
}
const reusePoolInstances = (addresses: Pool[], existing: Pool[]): Pool[] => {
  return addresses.map((pool) => existing.find((item) => item.address === pool.address) || pool);
}
export const loadFogataPools = async () => {
  try {
    const currentEnv = get(env);
    const [approved] = await multicallRead([
      { contractId: currentEnv.pools_address, abi: koilibAbi(poolsAbiJson), method: "get_approved_pools", args: {limit: 200} },
    ]);
    approvedPools.set(reusePoolInstances(poolsFromListResult(approved), get(approvedPools)));
  } catch (error) {
    console.log("Error in loadFogataPools: " + error);
  }
}

export const loadReservedKoinForManagement = async (pool: Pool, userAddress?: string) => {
  const poolAbi = koilibAbi(poolAbiJson);
  const requests: MulticallRequest[] = [
    { contractId: pool.address, abi: poolAbi, method: "get_all_reserved_koin", args: {} },
  ];
  if (userAddress) {
    requests.push({ contractId: pool.address, abi: poolAbi, method: "get_reserved_koin", args: { account: userAddress } });
  }
  const results = await multicallRead(requests);
  pool.reservedKoin = uint64Value(results[0]);
  if (userAddress) {
    pool.userReservedKoin = uint64Value(results[1]);
  }
}

export const refreshPools = async (pools: Pool[], options: RefreshPoolsOptions = {}) => {
  const instances = pools.filter((pool) => pool.address);
  if (instances.length === 0) { return; }

  const currentEnv = get(env);
  const poolAbi = koilibAbi(poolAbiJson);
  const pobAbi = koilibAbi(pobAbiJson);
  const addresses = [...new Set(instances.map((pool) => pool.address))];
  const requests: MulticallRequest[] = [
    { contractId: currentEnv.koin_address, abi: utils.tokenAbi, method: "totalSupply", args: {} },
    { contractId: currentEnv.vhp_address, abi: utils.tokenAbi, method: "totalSupply", args: {} },
    { contractId: currentEnv.pob_address, abi: pobAbi, method: "get_consensus_parameters", args: {} },
    { contractId: currentEnv.pob_address, abi: pobAbi, method: "get_metadata", args: {} },
  ];

  type PoolRequestIndex = {
    params: number;
    koin: number;
    vhp: number;
    state?: number;
    userBalance?: number;
    collectPrefs?: number;
  };
  const indexByAddress = new Map<string, PoolRequestIndex>();

  for (const address of addresses) {
    const poolRequests: PoolRequestIndex = {
      params: requests.length,
      koin: requests.length + 1,
      vhp: requests.length + 2,
    };
    requests.push(
      { contractId: address, abi: poolAbi, method: "get_pool_params", args: {} },
      { contractId: currentEnv.koin_address, abi: utils.tokenAbi, method: "balanceOf", args: { owner: address } },
      { contractId: currentEnv.vhp_address, abi: utils.tokenAbi, method: "balanceOf", args: { owner: address } },
    );
    if (options.includePoolState) {
      poolRequests.state = requests.length;
      requests.push({ contractId: address, abi: poolAbi, method: "get_pool_state", args: {} });
    }
    if (options.includeUserPoolData && options.userAddress) {
      poolRequests.userBalance = requests.length;
      poolRequests.collectPrefs = requests.length + 1;
      requests.push(
        { contractId: address, abi: poolAbi, method: "balance_of", args: { account: options.userAddress } },
        { contractId: address, abi: poolAbi, method: "get_collect_koin_preferences", args: { account: options.userAddress } },
      );
    }
    indexByAddress.set(address, poolRequests);
  }

  const results = await multicallRead(requests);
  const globals: ApyGlobals = {
    totalKoin: uint64Value(results[0]),
    totalVhp: uint64Value(results[1]),
    pobConsensusParams: decodedResult(results[2])?.value,
    pobMetadata: decodedResult(results[3])?.value,
  };

  for (const pool of instances) {
    const index = indexByAddress.get(pool.address);
    if (!index) { continue; }
    const params = decodedResult(results[index.params]);
    if (params) {
      pool.parameters = { ...new PoolParams(), ...params };
      if (!pool.parameters.beneficiaries) { pool.parameters.beneficiaries = []; }
    }
    pool.wallet.balances.koin = uint64Value(results[index.koin]);
    pool.wallet.balances.vhp = uint64Value(results[index.vhp]);
    if (index.state !== undefined) {
      pool.state = { ...new PoolState(), ...decodedResult(results[index.state]) };
    }
    if (index.userBalance !== undefined) {
      const balance = decodedResult(results[index.userBalance]);
      pool.userBalanceKoin = BigInt(balance?.koin_amount ?? "0");
      pool.userBalanceVhp = BigInt(balance?.vhp_amount ?? "0");
      pool.userBalanceVapor = BigInt(balance?.vapor_amount ?? "0");
      pool.userBalance = pool.userBalanceKoin + pool.userBalanceVhp;
    }
    if (index.collectPrefs !== undefined && options.userAddress) {
      const rawParameters = decodedResult(results[index.collectPrefs]);
      pool.collectKoinPreferences.account = rawParameters?.account || options.userAddress;
      pool.collectKoinPreferences.all_after_virtual = BigInt(rawParameters?.all_after_virtual || 0);
      pool.collectKoinPreferences.percentage_koin = rawParameters?.percentage_koin || 0;
    }
    await pool.calculateApy(globals);
    pool.loaded = true;
  }

  if (options.includeMana) {
    await Promise.all(instances.map(async (pool) => {
      pool.wallet.balances.mana = BigInt(await getAccountRc(pool.address)) || BigInt(0);
    }));
  }
}

export type PoolProductionLevel = "red" | "yellow" | "green";

export type PoolProductionStatus = {
  production: number;
  level: PoolProductionLevel;
  lastBlockTime: number | null;
};

const getLastBlocksProduced = async (address: string) => {
  const provider = getRpcProvider();
  const regsPerCall = 30;
  let seqNum: string | null = null;
  for (let page = 0; page < 30; page++) {
    const result = await provider.call<{
      values?: {
        seq_num: string;
        block?: { header: { timestamp: string } };
      }[];
    }>("account_history.get_account_history", {
      address,
      ascending: false,
      limit: regsPerCall,
      irreversible: false,
      seq_num: seqNum,
    });
    if (!result?.values?.length) { return []; }
    const blocks = result.values.filter((val) => !!val.block).map((val) => val.block!);
    if (blocks.length > 0) { return blocks; }
    seqNum = result.values[result.values.length - 1].seq_num;
    if (Number(seqNum) === 0) { return []; }
  }
  return [];
};

const productionLevel = (production: number): PoolProductionLevel => {
  if (production < 15) { return "red"; }
  if (production < 70) { return "yellow"; }
  return "green";
};

export const checkPoolProduction = async (address: string): Promise<PoolProductionStatus> => {
  const currentEnv = get(env);
  const pobAbi = koilibAbi(pobAbiJson);
  const [vhpResult, metadataResult, consensusResult] = await multicallRead([
    { contractId: currentEnv.vhp_address, abi: utils.tokenAbi, method: "balanceOf", args: { owner: address } },
    { contractId: currentEnv.pob_address, abi: pobAbi, method: "get_metadata", args: {} },
    { contractId: currentEnv.pob_address, abi: pobAbi, method: "get_consensus_parameters", args: {} },
  ]);

  const vhpBalance = Number(uint64Value(vhpResult));
  const metadata = decodedResult(metadataResult)?.value;
  const consensus = decodedResult(consensusResult)?.value;
  if (!metadata?.difficulty || vhpBalance <= 0) {
    return { production: 0, level: "red", lastBlockTime: null };
  }

  const difficulty = Number("0x" + utils.toHexString(utils.decodeBase64url(metadata.difficulty)));
  const quantumLength = Number(consensus?.quantum_length || 10);
  const timeToProduce = Math.floor((quantumLength * difficulty) / vhpBalance);
  const blocks = await getLastBlocksProduced(address);
  if (blocks.length === 0 || timeToProduce <= 0) {
    return { production: 0, level: "red", lastBlockTime: null };
  }

  const firstBlock = blocks[blocks.length - 1];
  const lastBlock = blocks[0];
  const firstTime = Number(firstBlock.header.timestamp);
  const lastTime = Number(lastBlock.header.timestamp);
  const now = Date.now();
  const deltaTime = now - lastTime;
  const historicalAverage = blocks.length > 1
    ? (lastTime - firstTime) / (blocks.length - 1)
    : timeToProduce;

  // Use the slower of recent pace and time since the last block.
  // A long shutdown must not be averaged away across older blocks.
  const averageTimeToProduce = Math.max(historicalAverage, deltaTime, 1);

  const production = (timeToProduce * 100) / averageTimeToProduce;
  return {
    production,
    level: productionLevel(production),
    lastBlockTime: lastTime,
  };
};

export const refreshPoolPage = async (pool: Pool, userWallet: Wallet, userAddress?: string) => {
  await refreshPools([pool], {
    userAddress,
    includeMana: true,
    includePoolState: true,
    includeUserPoolData: !!userAddress,
  });
  if (userAddress) {
    await userWallet.loadBalances(userAddress);
  }
}

export const loadWalletBalances = async (wallet: Wallet, address: string, includeVapor = true) => {
  const currentEnv = get(env);
  const requests: MulticallRequest[] = [
    { contractId: currentEnv.koin_address, abi: utils.tokenAbi, method: "balanceOf", args: { owner: address } },
    { contractId: currentEnv.vhp_address, abi: utils.tokenAbi, method: "balanceOf", args: { owner: address } },
  ];
  if (includeVapor) {
    requests.push({ contractId: currentEnv.sponsors_address, abi: utils.tokenAbi, method: "balanceOf", args: { owner: address } });
  }
  const results = await multicallRead(requests);
  wallet.balances.koin = uint64Value(results[0]);
  wallet.balances.vhp = uint64Value(results[1]);
  if (includeVapor) {
    wallet.balances.vapor = uint64Value(results[2]);
  }
  wallet.balances.mana = BigInt(await getAccountRc(address)) || BigInt(0);
}

export const refreshSponsorsContract = async (sponsorsAddress: string, sponsorsWallet: Wallet): Promise<bigint> => {
  const currentEnv = get(env);
  const results = await multicallRead([
    { contractId: currentEnv.koin_address, abi: utils.tokenAbi, method: "balanceOf", args: { owner: sponsorsAddress } },
    { contractId: currentEnv.vhp_address, abi: utils.tokenAbi, method: "balanceOf", args: { owner: sponsorsAddress } },
    { contractId: currentEnv.sponsors_address, abi: utils.tokenAbi, method: "totalSupply", args: {} },
  ]);
  sponsorsWallet.balances.koin = uint64Value(results[0]);
  sponsorsWallet.balances.vhp = uint64Value(results[1]);
  sponsorsWallet.balances.mana = BigInt(await getAccountRc(sponsorsAddress)) || BigInt(0);
  return uint64Value(results[2]);
}

// run by each $page every time the user store changes so our localStorage users stay updated
export const updateUsers = (user: User) => {
  if (user?.address) {
    let u = get(users);
    u[user.address] = user;
    users.set(u);
  }
}

export const poolsRead = async (methodName: string, args = {}): Promise<any> => {
  return contractOperation(get(env).pools_address, koilibAbi(poolsAbiJson), methodName, args, []).then((result) => {
    return Promise.resolve(result);
  }, (error) => {});
}
export const poolsWrite = async (methodName: string, args: any, description: string) => {
  return contractWriteWithToasts(get(env).pools_address, poolsAbiJson, methodName, args, description);
}

export const pobRead = async (methodName: string, args = {}): Promise<any> => {
  return contractOperation(get(env).pob_address, koilibAbi(pobAbiJson), methodName, args, []).then((result) => {
    return Promise.resolve(result?.value);
  }, (error) => {});
}
export const pobWrite = async (methodName: string, args: any, description: string) => {
  return contractWriteWithToasts(get(env).pob_address, pobAbiJson, methodName, args, description);
}


export const vaporBalanceOf = async (address: string): Promise<bigint> => {
  return sponsorsRead("balance_of", {owner: address}).then((result) => {
    return Promise.resolve((result?.value) ? BigInt(result?.value) : BigInt(0));
  });
}
export const sponsorsRead = async (methodName: string, args = {}): Promise<any> => {
  return contractOperation(get(env).sponsors_address, koilibAbi(sponsorsAbiJson), methodName, args, []).then((result) => {
    return Promise.resolve(result);
  });
}
export const sponsorsWrite = async (methodName: string, args: any, description: string) => {
  return contractWriteWithToasts(get(env).sponsors_address, sponsorsAbiJson, methodName, args, description);
}
export const addressOfContractNamed = async (name: string) => {
  const storedUser = get(user);
  const rpc = storedUser.selectedRpcUrl || storedUser.customRpc.url;
  const provider = new Provider([addHttps(rpc)]);
  // hardcoded addresses to reduce RPC calls
  const knownContracts = {
    koin: "19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK",
    vhp: "12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq",
    pob: "159myq5YUhhoVWu3wsHKHiJYKPKGUrGiyv",
    governance: "19qj51eTbSFJYU7ZagudkpxPgNSzPMfdPX",
    resources: "1HGN9h47CzoFwU2bQZwe6BYoX4TM6pXc4b",
    claim: "18zw3ZokdfHtudzaWAUnU4tUvKzKiJeN76",
    name_service: "19WxDJ9Kcvx4VqQFkpwVmwVEy1hMuwXtQE",
  };
  if (knownContracts[name]) {
    return knownContracts[name];
  }
  const result = await provider.invokeGetContractAddress(name);
  return result.value.address;
}
export const poolOperation = async (pool: Pool, methodName: string, koinAmount: bigint, vhpAmount: bigint) => {
  let staking = (methodName.substring(0, 5) == "stake");
  let opName = staking ? "deposit" : "withdrawal";
  let tokenName = "KOIN";
  if (koinAmount > BigInt(0) && vhpAmount > BigInt(0)) { tokenName = "KOIN and VHP"; }
  if (koinAmount > BigInt(0) && vhpAmount == BigInt(0)) { tokenName = "KOIN"; }
  if (vhpAmount > BigInt(0) && koinAmount == BigInt(0)) { tokenName = "VHP"; }
  var allowances: TransactionAllowance[] = [];
  if (staking) {
    if (koinAmount > BigInt(0)) {
      allowances.push(new TransactionAllowance().forToken(get(env).koin_address, get(env).pob_address, koinAmount));
    }
    allowances.push(new TransactionAllowance().forToken(get(env).vhp_address, pool.address, koinAmount + vhpAmount));
  }
  return contractOperationWithToasts(pool.address, koilibAbi(poolAbiJson), methodName, { account: get(user).address, koin_amount: koinAmount.toString(), vhp_amount: vhpAmount.toString() }, allowances, tokenName + " " + opName);
}
export const poolRead = async (address: string, methodName: string, args: any) => {
  return contractOperation(address, koilibAbi(poolAbiJson), methodName, args, []).then((result) => {
    return Promise.resolve(result);
  }).catch((error) => {
    console.log("Error in poolRead: "+error);
  });
}
export const poolWrite = async (address: string, methodName: string, args: any, description: string, allowances: TransactionAllowance[] = []) => {
  return contractOperationWithToasts(address, poolAbiJson, methodName, args, allowances ,description);
}


  // wait to be mined
export const contractOperationWithToasts = async (address: string, abi: any, methodName: string, args: any, allowances: TransactionAllowance[], description: string) => {
  let timeout = 30000;
  return contractOperation(address, abi, methodName, args, allowances).then((transaction: TransactionJsonWait) => {
    if (!transaction) throw new Error("Undefined transaction");
    let toastId = infoToast("Transaction submitted", "The transaction containing your " + description + " is being processed.  This may take some time.", 0).id;
    transaction.wait("byBlock", timeout).then((blockInfo) => {
      removeToastWithId(toastId);
      successToast("Transaction is complete","This transaction was completed successfully. View transaction on <a style=\"text-decoration: underline;\" target=\"_blank\" rel=\"noopener\" href=\"https://koinosblocks.com/block/"+blockInfo.blockId+"\">Koinos Blocks</a>.", 10000);
    })
    .catch((error) => {
      console.log(error);
      removeToastWithId(toastId);
      warningToast("The transaction is taking a while", "The transaction was not included in a block after "+timeout / 1000+" seconds.  It may yet complete, but you will not be further notified.")
    });
    return Promise.resolve(transaction);
  })
  .catch((error) => {
    errorToast("Your "+ description + " transaction failed","The transaction will not be processed. "+error, 0);
    return Promise.reject(error);
  });
}

export const contractWriteWithToasts = async (address: string, abiJson: any, methodName: string, args: any, description: string) => {
  return contractOperationWithToasts(address, koilibAbi(abiJson), methodName, args, [], description);
}

export const tokenBalanceOf = async (contractAddress: string, address: string): Promise<bigint> => {
  return contractOperation(contractAddress, utils.tokenAbi, "balanceOf", {owner: address}, []).then((result) => {
    return Promise.resolve(BigInt(result?.value || 0) || BigInt(0));
  });
}
export const tokenTotalSupply = async (contractAddress: string): Promise<bigint> => {
  return contractOperation(contractAddress, utils.tokenAbi, "totalSupply", {}, []).then((result) => {
    return Promise.resolve(BigInt(result?.value || 0) || BigInt(0));
  });
}





export const getAccountRc = (account: string): Promise<string> => {
  const storedUser = get(user);
  const rpc = storedUser.selectedRpcUrl || storedUser.customRpc.url;
  if (!rpc) { return Promise.reject(new Error("No rpc")); }
  const provider = new Provider([addHttps(rpc)]);
  return provider.getAccountRc(account);
}

// How to generate types:
// clone koilib
// clone fogata, or whatever project the .proto files are in
// modify koilib/generateJsonKoinosProto.js to reference proto file(s) (as *.proto if there > 1) and output location
// node generateJsonKoinosProto.js
export const koilibAbi = (abiJson: {methods: any, types: any}): Abi => {
  return {
    koilib_types: abiJson.types,
    ...abiJson
  }
}
export const contractOperation = async (contractAddress: string, abi: Abi, methodName: string, args: any, allowances: TransactionAllowance[]): Promise<any> => {
  const storedUser = get(user);
  const rpc = storedUser.selectedRpcUrl || storedUser.customRpc.url;
  if (!rpc) { return Promise.reject(new Error("No rpc")); }
  const provider = new Provider([addHttps(rpc)]);
  const signerAddress = storedUser.address;
  const signer = signerAddress ? kondor.getSigner(signerAddress, {
    provider: provider,
  }) as Signer : undefined;

  let rcLimitString = "0";
  let nextNonce = "";
  const contract = new Contract({
    id: contractAddress,
    abi: abi,
  });
  let readOnly = abi.methods[methodName]?.read_only;
  if (!readOnly) {
    const availableRc = await provider.getAccountRc(storedUser.address);
    rcLimitString = Math.min(parseFloat(get(rcLimit)), parseFloat(availableRc)).toString();
    nextNonce = await provider.getNextNonce(storedUser.address);
    const tx = new Transaction({
      signer,
      provider,
      options: { rcLimit: rcLimitString }
    });
    for (const allowance of allowances) {
      const allowanceContract = new Contract({
        id: allowance.contractAddress,
        abi: allowance.abi,
      });
      await tx.pushOperation(allowanceContract.functions[allowance.method], allowance.args);
    }
    await tx.pushOperation(contract.functions[methodName], args);
    const receipt = await tx.send().catch();
    if (receipt) {
      return Promise.resolve(tx);
    } else {
      return Promise.reject(`Undefined transaction in response: ${JSON.stringify(receipt)}`);
    }
  } 
  else {
    contract.provider = provider;
    contract.signer = signer;
    let result = await contract.functions[methodName](args, { sendTransaction: false, rcLimit: rcLimitString, nonce: nextNonce, chainId: get(env).chain_id }).catch();
    if (result.result) {
      return Promise.resolve(result.result);
    } 
    else {
      return Promise.reject(`Undefined result in response: ${JSON.stringify(result)}`);
    }
  }
}

export const uploadUserContract = async (contractWasmBase64: string, abi: any): Promise<TransactionJsonWait> => {
  const storedUser = get(user);
  const rpc = storedUser.selectedRpcUrl || storedUser.customRpc.url;
  if (!rpc) { return Promise.reject(new Error("No rpc")); }
  const provider = new Provider([addHttps(rpc)]);
  if (!storedUser.address) {
    return Promise.reject(new Error("No wallet connected."));
  }
  const signer = kondor.getSigner(storedUser.address, {
    provider: provider,
  }) as Signer;
  signer.provider = provider;

  // NOTE:  Setting a testnet provider will not work here maybe because it’s kondor’s signer
  // transaction will still use mainnet.
  // uploadPoolContract works.  maybe because it creates its own signer with the private key
  
  const contract = new Contract({
    id: signer.getAddress(),
    abi: abi,
    provider: provider,
    bytecode: utils.decodeBase64(contractWasmBase64),
    signer: signer
  });


  let rcLimitString = "0";
  let nextNonce = "";
  const availableRc = await provider.getAccountRc(signer.getAddress());
  rcLimitString = Math.min(parseFloat(get(rcLimit)), parseFloat(availableRc)).toString();
  nextNonce = await provider.getNextNonce(signer.getAddress());

  const { receipt, transaction } = await contract.deploy({
    abi: JSON.stringify(abi),
    authorizesTransactionApplication: true,
    nextOperations: [],
    rcLimit: rcLimitString,
    nonce: nextNonce,
    chainId: get(env).chain_id,
  });

  if (transaction) {
    // console.log(transaction);
    return Promise.resolve(transaction);
  }
  return Promise.reject(new Error("Deploy transaction did not succeed"));
  
}

export const uploadPoolContract = async (contractWasmBase64: string, abi: any, poolParams: PoolParams): Promise<TransactionJsonWait> => {
  const storedUser = get(user);
  const rpc = storedUser.selectedRpcUrl || storedUser.customRpc.url;
  if (!rpc) { return Promise.reject(new Error("No rpc")); }
  const provider = new Provider([addHttps(rpc)]);
  if (!storedUser.address) {
    return Promise.reject(new Error("No wallet connected."));
  }
  const signer = kondor.getSigner(storedUser.address, {
    provider: provider,
  });
  signer.provider = provider;

  // New disposable account for contract
  const privateKeyBytes = new Uint8Array(32);
  self.crypto.getRandomValues(privateKeyBytes);
  const contractSigner = new Signer({
    privateKey: utils.toHexString(privateKeyBytes),
    provider: provider
  });

  const contract = new Contract({
    id: contractSigner.address,
    abi: abi,
    provider: provider,
    bytecode: utils.decodeBase64(contractWasmBase64),
    signer: contractSigner,
    options: {
      payer: signer.getAddress(),
      beforeSend: async (tx: TransactionJson, options) => {
        await signer.signTransaction(tx, options?.abis);
      },
    }
  });

  contract.options.onlyOperation = true;
  const { operation: takeOwnership } = await contract.functions.set_owner({ account: signer.getAddress() });
  const { operation: setPoolParams } = await contract.functions.set_pool_params(poolParams);
  const { operation: reburnToInit } = await contract.functions.reburn_and_snapshot({});
  contract.options.onlyOperation = false;

  let rcLimitString = "0";
  let nextNonce = "";
  const availableRc = await provider.getAccountRc(signer.getAddress());
  rcLimitString = Math.min(parseFloat(get(rcLimit)), parseFloat(availableRc)).toString();
  nextNonce = await provider.getNextNonce(signer.getAddress());

  const { receipt, transaction } = await contract.deploy({
    abi: JSON.stringify(abi),
    authorizesCallContract: true,
    authorizesTransactionApplication: true,
    authorizesUploadContract: true,
    nextOperations: [takeOwnership, setPoolParams, reburnToInit],
    rcLimit: rcLimitString,
    nonce: nextNonce,
    chainId: get(env).chain_id,
  });

  if (transaction) {
    // console.log(contractSigner.address);
    // console.log(transaction);
    return Promise.resolve(transaction);
  }
  return Promise.reject(new Error("Deploy transaction did not succeed"));
  
}







export function clone(o: any): any {
  return JSON.parse(JSON.stringify(o));
} 

export function addHttps(url: string): string {
  if (url && !/^https?:\/\//i.test(url)) {
      url = 'https://' + url;
  }
  return url;
}


export function intervalDisplayFormat(intervalMs: number): string {
  if (intervalMs > 1000 * 60 * 60 * 24) { return (intervalMs / (1000 * 60 * 60 * 24)).toLocaleString([], {maximumFractionDigits: 2}) + " days"; }
  if (intervalMs > 1000 * 60 * 60) { return (intervalMs / (1000 * 60 * 60)).toLocaleString([], {maximumFractionDigits: 2}) + " hours"; }
  if (intervalMs > 1000 * 60) { return (intervalMs / (1000 * 60)).toLocaleString([], {maximumFractionDigits: 2}) + " minutes"; }
  if (intervalMs > 1000) { return (intervalMs / (1000)).toLocaleString([], {maximumFractionDigits: 2}) + " seconds"; }
  return String(intervalMs) + " ms";
}
export function balanceToFloat(balance: bigint): number {
  return parseFloat(utils.formatUnits(balance, 8));
}
export function balanceDisplayFormat(balance: bigint, language: string = "en-US"): string {
  let dec = balanceToFloat(balance);
  if (dec == 0) { return "0"; }
  if (dec <= 0.0001) { return dec.toLocaleString(language, {minimumFractionDigits:8, maximumFractionDigits: 8}); }
  if (dec <= 1) { return dec.toLocaleString(language, {minimumFractionDigits:5, maximumFractionDigits: 5}); }
  if (dec <= 100) { return dec.toLocaleString(language, {minimumFractionDigits:3, maximumFractionDigits: 3}); } // less than 100
  if (dec <= 1000) { return dec.toLocaleString(language, {minimumFractionDigits:2, maximumFractionDigits: 2}); }  // less than 1k
  if (dec <= 1000000) { return dec.toLocaleString(language, {minimumFractionDigits:2, maximumFractionDigits: 2}); } // less than 1M
  return dec.toLocaleString(language, {minimumFractionDigits:0}); // over 1M
}
export function balanceTooltipFormat(balance: bigint, language: string = "en-US"): string {
  let dec = balanceToFloat(balance);
  return dec.toLocaleString(language, {minimumFractionDigits:8});
}




let position = "toast-start";

export function showConnectionToast() {
  if (toastsContainId("connection-message")) { return; }
  let toast = new Toast("warning", "", "Connection attempts recently failed", 0, position);
  toast.id = "connection-message";
  addToast(toast);
  return toast;
}
export function hideConnectionToast() {
  removeToastWithId("connection-message");
}
export function successToast(title: string, message: string, duration: number = 0): Toast {
  let toast = new Toast("success", title, message, duration, position);
  addToast(toast);
  return toast;
}
export function infoToast(title: string, message: string, duration: number = 0): Toast {
  let toast = new Toast("info", title, message, duration, position);
  addToast(toast);
  return toast;
}
export function warningToast(title: string, message: string, duration: number = 0): Toast {
  let toast = new Toast("warning", title, message, duration, position);
  addToast(toast);
  return toast;
}
export function errorToast(title: string, message: string, duration: number = 0): Toast {
  let toast = new Toast("error", title, message, duration, position);
  addToast(toast);
  return toast;
}
export function addToast(toast: Toast) {
  let currentToasts = get(toasts);
  currentToasts.push(toast);
  toasts.set(currentToasts);
  if (toast.duration > 0) {
    setTimeout(() => { removeToastWithId(toast.id); }, toast.duration);
  }
}
export function toastsContainId(id: string) {
  let currentToasts = get(toasts);
  return currentToasts.some(e => e.id === id);
}
export function removeToastWithId(id: string) {
  let currentToasts = get(toasts);
  toasts.set(currentToasts.filter(object => {
    return object.id !== id;
  }));
}



























	// block simulator to verify assumptions on inflation and apy calculations
	// 0% take -> 1.9999360139121
	// 5% take each block -> 1.89899585612153 (1.899%)
	// 5% take at the end -> 1.89993921322 (1.900%)
	// function runBlockSimulation(count: number): number {
	// 	let take = 0;
	// 	let takeAmount = 0.0;
	// 	let supply = 100000000;
	// 	let percent = 0.019802;	// produces 1.9999360139121% inflation (simulated output of pob contract minting with this value)
	// 	// let percent = .019802625;	// closer to producing exactly 2%
	// 	for (let i = 0; i < count; i++) {
	// 		let newSupply = block(supply, percent);
	// 		let reward = newSupply - supply;
	// 		let thisTake = reward * takeAmount;
	// 		supply = newSupply - thisTake;
	// 		take += thisTake;
	// 		// supply = block(supply, percent);
	// 	}
	// 	console.log("take: "+take);
	// 	return supply;
	// }
	// function block(supply: number, percent: number): number {
	// 	let yearlyInflationTokens = supply * percent;
	// 	let blocksPerYear = 31536000000 / 3000;
	// 	let blockReward = yearlyInflationTokens / blocksPerYear;
	// 	return supply + blockReward;
	// }
	// runBlockSimulation(10512000);



// export const burnKoinPoolOperation = async (pool: Pool, methodName: string, token: string, amount: number) => {
//   let opType = (methodName.substring(0, 5) == "depos") ? "deposit" : "withdrawal";
//   let timeout = 30000;
//   return contractOperation(pool.address, koilibAbi(burnKoinPoolAbiJson), methodName, { account: get(user).address, value: amount }).then((transaction: TransactionJsonWait) => {
//     let toastId = infoToast(token + " " + opType + " submitted", "The transaction containing your " + token + " " + opType + " is being processed.  This may take some time.", 0).id;
//     transaction.wait("byBlock", timeout).then((blockInfo) => {
//       removeToastWithId(toastId);
//       successToast("Transaction is complete","This transaction was completed successfully. View transaction on <a style=\"text-decoration: underline;\" target=\"_blank\" rel=\"noopener\" href=\"https://koinosblocks.com/tx/"+transaction.id+"\">Koinos Blocks</a>.", 6000);
//     })
//     .catch((error) => {
//       removeToastWithId(toastId);
//       warningToast("The transaction is taking a while", "The transaction was not included in a block after "+timeout / 1000+" seconds.  It may yet complete, but you will not be further notified.")
//     });
//     return Promise.resolve(transaction);
//   })
//   .catch((error) => {
//     errorToast(token + " " + opType + " transaction failed","The transaction will not be processed. "+error, 5000);
//     Promise.reject(error);
//   });
// }
