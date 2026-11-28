import { describe, expect, test } from '@jest/globals';
import { keccak256, toBytes } from 'viem';
import { linkBytecode, loadArtifact } from '../../src/node/artifact-helper';

const firstLibrary = `0x${'11'.repeat(20)}`;
const secondLibrary = `0x${'22'.repeat(20)}`;

// The standard compiler linkReferences shape, with offsets measured in bytes.
const artifact = {
    abi: [],
    bytecode: {
        object: '6000' + '00'.repeat(20) + '00',
        linkReferences: { 'B.sol': { Lib: [{ start: 2, length: 20 }] } },
    },
};

describe('artifact library resolution', () => {
    test('uses the exact source-qualified library regardless of mapping order', () => {
        for (const mappings of [
            { 'A.sol:Lib': firstLibrary, 'B.sol:Lib': secondLibrary },
            { 'B.sol:Lib': secondLibrary, 'A.sol:Lib': firstLibrary },
        ]) {
            expect(loadArtifact(artifact, mappings).bytecode).toBe(`0x6000${secondLibrary.slice(2)}00`);
        }
    });

    test('prefers the exact source-qualified key over an explicit short-name fallback', () => {
        expect(loadArtifact(artifact, { Lib: firstLibrary, 'B.sol:Lib': secondLibrary }).bytecode).toBe(
            `0x6000${secondLibrary.slice(2)}00`
        );
        expect(loadArtifact(artifact, { Lib: firstLibrary }).bytecode).toBe(`0x6000${firstLibrary.slice(2)}00`);
    });

    test('requires source-qualified addresses when creation code references two libraries with the same name', () => {
        const bytecode = '0x' + '00'.repeat(40);
        const linkReferences = {
            'A.sol': { Lib: [{ start: 0, length: 20 }] },
            'B.sol': { Lib: [{ start: 20, length: 20 }] },
        };
        for (const fields of [{ bytecode, linkReferences }, { bytecode: { object: bytecode, linkReferences } }]) {
            const input = { abi: [], ...fields };
            expect(() => loadArtifact(input, { Lib: firstLibrary })).toThrow(/Ambiguous.*A.sol:Lib/);
            expect(() => loadArtifact(input, { 'A.sol:Lib': firstLibrary, Lib: secondLibrary })).toThrow(
                /Ambiguous.*B.sol:Lib/
            );
            expect(loadArtifact(input, { 'A.sol:Lib': firstLibrary, 'B.sol:Lib': secondLibrary }).bytecode).toBe(
                firstLibrary + secondLibrary.slice(2)
            );
        }
    });

    test('rejects a mapping for a different source file or an inherited key', () => {
        expect(() => loadArtifact(artifact, { 'A.sol:Lib': firstLibrary })).toThrow('Missing link reference');
        expect(() => loadArtifact(artifact, Object.create({ Lib: firstLibrary }))).toThrow('Missing link reference');
    });
});

describe('deployment bytecode validation', () => {
    const library = 'A.sol:Lib';
    const identifier = keccak256(toBytes(library)).slice(2, 36);
    const placeholder = `__$${identifier}$__`;

    test('uses only creation bytecode and its own library offsets', () => {
        const creation = '0x60' + '00'.repeat(20);
        const runtimeOffsets = { 'B.sol': { Lib: [{ start: 0, length: 20 }] } };
        const creationOffsets = { 'B.sol': { Lib: [{ start: 1, length: 20 }] } };
        const mappings = { Lib: firstLibrary };
        expect(
            loadArtifact({ abi: [], bytecode: creation, deployedLinkReferences: runtimeOffsets }, mappings).bytecode
        ).toBe(creation);
        for (const fields of [
            { bytecode: creation, linkReferences: creationOffsets },
            { bytecode: { object: creation, linkReferences: creationOffsets } },
        ]) {
            expect(
                loadArtifact({ abi: [], ...fields, deployedLinkReferences: runtimeOffsets }, mappings).bytecode
            ).toBe('0x60' + firstLibrary.slice(2));
        }
    });

    test('links compiler hash placeholders and strips mapping comments from output', () => {
        const raw = `60${placeholder}00\n// ${placeholder} -> ${library}\n`;
        expect(linkBytecode(raw, { [library]: firstLibrary })).toBe(`0x60${firstLibrary.slice(2)}00`);
    });

    test('rejects ambiguous short placeholders unless explicitly mapped', () => {
        const mappings = { 'A.sol:Lib': firstLibrary, 'B.sol:Lib': secondLibrary };
        expect(() => linkBytecode('__Lib__', mappings)).toThrow('Ambiguous library mapping');
        expect(linkBytecode('__Lib__', { ...mappings, Lib: secondLibrary })).toBe(secondLibrary);
    });

    test('links mixed name and hash placeholders without retaining comments', () => {
        expect(linkBytecode(`__Lib__${placeholder}`, { [library]: firstLibrary })).toBe(
            `0x${firstLibrary.slice(2)}${firstLibrary.slice(2)}`
        );
    });

    test.each(['0x', '0x123', '0x60zz', '6000 garbage', '__Missing__'])('rejects invalid bytecode %s', (raw) => {
        expect(() => linkBytecode(raw)).toThrow();
    });

    test('rejects invalid artifact bytes after structured linking', () => {
        expect(() => loadArtifact({ abi: [], bytecode: '0x60zz' })).toThrow('hexadecimal bytes');
    });
});

test.each(['0x1', `0x${'11'.repeat(19)}`, `0x${'11'.repeat(21)}`, `0x${'gg'.repeat(20)}`])(
    'rejects invalid library addresses in every linking entry: %s',
    (address) => {
        expect(() => loadArtifact(artifact, { Lib: address })).toThrow('exactly 20');
        expect(() => linkBytecode('__Lib__', { Lib: address })).toThrow('exactly 20');
        const key = 'B.sol:Lib';
        const placeholder = `__$${keccak256(toBytes(key)).slice(2, 36)}$__`;
        expect(() => linkBytecode(placeholder, { [key]: address })).toThrow('exactly 20');
    }
);

test.each([NaN, Infinity, 1.5, -1])('rejects invalid structured byte offsets: %s', (start) => {
    const invalid = {
        ...artifact,
        bytecode: { ...artifact.bytecode, linkReferences: { 'B.sol': { Lib: [{ start, length: 20 }] } } },
    };
    expect(() => loadArtifact(invalid, { Lib: firstLibrary })).toThrow('out of bounds');
});
