// Auto-generated from OneClickRouter.json.
// Do not edit manually. Regenerate via scripts when source ABI changes.

export const CURRENT_ONE_CLICK_ROUTER_ABI = [
    {
        type: 'constructor',
        stateMutability: 'nonpayable',
        inputs: [],
    },
    {
        name: 'DEFAULT_ADMIN_ROLE',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'bytes32',
            },
        ],
    },
    {
        name: 'DELEGATE_TYPEHASH',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'bytes32',
            },
        ],
    },
    {
        name: 'DOMAIN_TYPEHASH',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'bytes32',
            },
        ],
    },
    {
        name: 'EMERGENCY_ROLE',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'bytes32',
            },
        ],
    },
    {
        name: 'OPERATOR_ROLE',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'bytes32',
            },
        ],
    },
    {
        name: 'UNDELEGATE_TYPEHASH',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'bytes32',
            },
        ],
    },
    {
        name: 'allowedTarget',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'address',
            },
        ],
        outputs: [
            {
                type: 'bool',
            },
        ],
    },
    {
        name: 'delegateBySig',
        type: 'function',
        stateMutability: 'payable',
        inputs: [
            {
                type: 'address',
                name: 'user',
            },
            {
                type: 'address',
                name: 'delegatee',
            },
            {
                type: 'uint8',
                name: 'v',
            },
            {
                type: 'bytes32',
                name: 'r',
            },
            {
                type: 'bytes32',
                name: 's',
            },
            {
                type: 'uint32',
                name: 'deadline',
            },
        ],
        outputs: [],
    },
    {
        name: 'delegateState',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'address',
            },
        ],
        outputs: [
            {
                type: 'address',
                name: 'delegatee',
            },
            {
                type: 'uint64',
                name: 'nonce',
            },
        ],
    },
    {
        name: 'emergencyRevoke',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address',
                name: 'user',
            },
        ],
        outputs: [],
    },
    {
        name: 'execute',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address',
                name: 'user',
            },
            {
                type: 'address[]',
                name: 'contractList',
            },
            {
                type: 'bytes[]',
                name: 'calldataList',
            },
        ],
        outputs: [],
    },
    {
        name: 'getDomainSeparator',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'bytes32',
            },
        ],
    },
    {
        name: 'getRoleAdmin',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
            },
        ],
        outputs: [
            {
                type: 'bytes32',
            },
        ],
    },
    {
        name: 'getRoleMember',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
            },
            {
                type: 'uint256',
                name: 'index',
            },
        ],
        outputs: [
            {
                type: 'address',
            },
        ],
    },
    {
        name: 'getRoleMemberCount',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
            },
        ],
        outputs: [
            {
                type: 'uint256',
            },
        ],
    },
    {
        name: 'grantRole',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
            },
            {
                type: 'address',
                name: 'account',
            },
        ],
        outputs: [],
    },
    {
        name: 'hasRole',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
            },
            {
                type: 'address',
                name: 'account',
            },
        ],
        outputs: [
            {
                type: 'bool',
            },
        ],
    },
    {
        name: 'initialize',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address',
                name: 'admin',
            },
        ],
        outputs: [],
    },
    {
        name: 'renounceRole',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
            },
            {
                type: 'address',
                name: 'account',
            },
        ],
        outputs: [],
    },
    {
        name: 'revokeRole',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
            },
            {
                type: 'address',
                name: 'account',
            },
        ],
        outputs: [],
    },
    {
        name: 'setAllowedTargets',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address[]',
                name: 'targets',
            },
            {
                type: 'bool',
                name: 'allowed',
            },
        ],
        outputs: [],
    },
    {
        name: 'supportsInterface',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'bytes4',
                name: 'interfaceId',
            },
        ],
        outputs: [
            {
                type: 'bool',
            },
        ],
    },
    {
        name: 'undelegateBySig',
        type: 'function',
        stateMutability: 'payable',
        inputs: [
            {
                type: 'address',
                name: 'user',
            },
            {
                type: 'uint8',
                name: 'v',
            },
            {
                type: 'bytes32',
                name: 'r',
            },
            {
                type: 'bytes32',
                name: 's',
            },
            {
                type: 'uint32',
                name: 'deadline',
            },
        ],
        outputs: [],
    },
    {
        name: 'AllowedTargetUpdated',
        type: 'event',
        inputs: [
            {
                type: 'address',
                name: 'target',
                indexed: true,
            },
            {
                type: 'bool',
                name: 'allowed',
            },
            {
                type: 'address',
                name: 'admin',
                indexed: true,
            },
        ],
    },
    {
        name: 'DelegateChanged',
        type: 'event',
        inputs: [
            {
                type: 'address',
                name: 'user',
                indexed: true,
            },
            {
                type: 'address',
                name: 'oldDelegatee',
                indexed: true,
            },
            {
                type: 'address',
                name: 'newDelegatee',
                indexed: true,
            },
            {
                type: 'uint64',
                name: 'nonce',
            },
            {
                type: 'address',
                name: 'operator',
            },
        ],
    },
    {
        name: 'Initialized',
        type: 'event',
        inputs: [
            {
                type: 'uint8',
                name: 'version',
            },
        ],
    },
    {
        name: 'RoleAdminChanged',
        type: 'event',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
                indexed: true,
            },
            {
                type: 'bytes32',
                name: 'previousAdminRole',
                indexed: true,
            },
            {
                type: 'bytes32',
                name: 'newAdminRole',
                indexed: true,
            },
        ],
    },
    {
        name: 'RoleGranted',
        type: 'event',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
                indexed: true,
            },
            {
                type: 'address',
                name: 'account',
                indexed: true,
            },
            {
                type: 'address',
                name: 'sender',
                indexed: true,
            },
        ],
    },
    {
        name: 'RoleRevoked',
        type: 'event',
        inputs: [
            {
                type: 'bytes32',
                name: 'role',
                indexed: true,
            },
            {
                type: 'address',
                name: 'account',
                indexed: true,
            },
            {
                type: 'address',
                name: 'sender',
                indexed: true,
            },
        ],
    },
    {
        name: 'ArraysLengthMismatch',
        type: 'error',
        inputs: [],
    },
    {
        name: 'CallFailed',
        type: 'error',
        inputs: [],
    },
    {
        name: 'DelegateeNotChanged',
        type: 'error',
        inputs: [],
    },
    {
        name: 'EmptyArrays',
        type: 'error',
        inputs: [],
    },
    {
        name: 'InvalidAdmin',
        type: 'error',
        inputs: [],
    },
    {
        name: 'InvalidDelegate',
        type: 'error',
        inputs: [],
    },
    {
        name: 'InvalidDelegatee',
        type: 'error',
        inputs: [],
    },
    {
        name: 'InvalidSignature',
        type: 'error',
        inputs: [],
    },
    {
        name: 'InvalidTarget',
        type: 'error',
        inputs: [
            {
                type: 'address',
                name: 'target',
            },
        ],
    },
    {
        name: 'NoDelegateSet',
        type: 'error',
        inputs: [],
    },
    {
        name: 'ReentrantCall',
        type: 'error',
        inputs: [],
    },
    {
        name: 'SignatureExpired',
        type: 'error',
        inputs: [],
    },
    {
        name: 'TargetNotAllowed',
        type: 'error',
        inputs: [
            {
                type: 'address',
                name: 'target',
            },
        ],
    },
] as const;

export const ONE_CLICK_ROUTER_ABI = CURRENT_ONE_CLICK_ROUTER_ABI;
