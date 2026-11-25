"""Namespace decorator: pure string prefixing over any store satisfying the port."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Literal, cast

from .atomic import AtomicMutationRejectedError, validate_atomic_request
from .filter import is_unstorable_identifier
from .types import (
    JsonObject,
    StoreFilter,
    StoreMeta,
    SyncStore,
    SyncStoreIndexes,
    SyncStoreInQuery,
)

__all__ = [
    "SEPARATOR",
    "NamespaceError",
    "NamespaceErrorCode",
    "NamespacedStore",
    "namespace_store",
]

SEPARATOR = "\u001f"

NamespaceErrorCode = Literal["invalid-namespace"]


class NamespaceError(ValueError):
    """Raised for an empty namespace or one containing the unit separator."""

    def __init__(self, code: NamespaceErrorCode, message: str) -> None:
        super().__init__(message)
        self.code: NamespaceErrorCode = code


def _assert_namespace(namespace: str) -> None:
    if len(namespace) == 0 or SEPARATOR in namespace:
        raise NamespaceError(
            "invalid-namespace",
            "namespace must be non-empty and must not contain the unit separator",
        )
    if is_unstorable_identifier(namespace):
        raise NamespaceError(
            "invalid-namespace", "namespace must not contain U+0000 or a lone surrogate"
        )


class NamespacedStore:
    """Prefixes every KV key and every collection name. Item ids are untouched.

    ``listWhereIn``, ``ensureIndex`` and atomic mutation (``getVersioned``,
    ``mutateAtomically``, ``atomic_limits``) are offered, over the namespace's own
    keys and collections, exactly when the store underneath offers them. Version
    tokens carry the namespace, so a token from one namespace is refused by
    another, as in TypeScript. ``pruneExpiredReceipts`` is not offered: it prunes
    the whole backing store.
    """

    def __init__(self, store: SyncStore, namespace: str) -> None:
        _assert_namespace(namespace)
        self._store = store
        self._namespace = namespace
        self._prefix = f"{namespace}{SEPARATOR}"
        if isinstance(store, SyncStoreInQuery):
            self.listWhereIn = self._list_where_in
        if isinstance(store, SyncStoreIndexes):
            self.ensureIndex = self._ensure_index
        if hasattr(store, "getVersioned") and hasattr(store, "mutateAtomically"):
            self.getVersioned = self._get_versioned
            self.mutateAtomically = self._mutate_atomically

    @property
    def atomic_limits(self) -> Any:
        """The request bounds the store underneath enforces."""
        return cast(Any, self._store).atomic_limits

    # Atomic mutation: the same binding as the TypeScript wrapper. Targets,
    # idempotency keys and version tokens are bound on the way in and unbound on
    # the way out.

    def _bind_version(self, version: str) -> str:
        return f"{self._namespace}\u0000{version}"

    def _unbind_version(self, version: str) -> str:
        prefix = f"{self._namespace}\u0000"
        if not version.startswith(prefix):
            raise AtomicMutationRejectedError(
                "invalid-request", "version token belongs to a different namespace"
            )
        return version[len(prefix) :]

    def _bind_target(self, target: dict[str, Any]) -> dict[str, Any]:
        if target["kind"] == "key":
            return {"kind": "key", "key": self._bind(target["key"])}
        return {
            "kind": "record",
            "collection": self._bind(target["collection"]),
            "id": target["id"],
        }

    def _unbind_target(self, target: dict[str, Any]) -> dict[str, Any]:
        if target["kind"] == "key":
            return {"kind": "key", "key": target["key"][len(self._prefix) :]}
        return {
            "kind": "record",
            "collection": target["collection"][len(self._prefix) :],
            "id": target["id"],
        }

    def _bind_condition(self, condition: dict[str, Any]) -> dict[str, Any]:
        bound = {**condition, "target": self._bind_target(condition["target"])}
        if condition["expected"] == "version":
            bound["version"] = self._unbind_version(condition["version"])
        return bound

    def _unbind_condition(self, condition: dict[str, Any]) -> dict[str, Any]:
        unbound = {**condition, "target": self._unbind_target(condition["target"])}
        if condition["expected"] == "version":
            unbound["version"] = self._bind_version(condition["version"])
        return unbound

    def _bind_operation(self, operation: dict[str, Any]) -> dict[str, Any]:
        if operation["op"] in ("set", "delete"):
            return {**operation, "key": self._bind(operation["key"])}
        return {**operation, "collection": self._bind(operation["collection"])}

    def _get_versioned(self, target: dict[str, Any]) -> dict[str, Any] | None:
        found = cast(Any, self._store).getVersioned(self._bind_target(target))
        if found is None:
            return None
        return {"value": found["value"], "version": self._bind_version(found["version"])}

    def _mutate_atomically(self, request: dict[str, Any]) -> dict[str, Any]:
        # Validate before touching the request, so malformed input keeps its
        # typed rejection and cannot be turned into a valid physical target.
        validated = validate_atomic_request(request, self.atomic_limits)
        bound: dict[str, Any] = {
            "conditions": [self._bind_condition(c) for c in validated.conditions],
            "operations": [self._bind_operation(o) for o in validated.operations],
        }
        if validated.idempotency is not None:
            bound["idempotency"] = {
                **validated.idempotency,
                "key": self._bind(validated.idempotency["key"]),
            }
        result = cast(Any, self._store).mutateAtomically(bound)
        status = result["status"]
        if status == "conflict":
            observed = result["observed"]
            return {
                **result,
                "condition": self._unbind_condition(result["condition"]),
                "observed": observed
                if observed in ("missing", "present")
                else self._bind_version(observed),
            }
        if status == "idempotency-conflict":
            return {**result, "key": result["key"][len(self._prefix) :]}
        return {
            **result,
            "versions": [
                {
                    "target": self._unbind_target(entry["target"]),
                    "version": None
                    if entry["version"] is None
                    else self._bind_version(entry["version"]),
                }
                for entry in result["versions"]
            ],
        }

    def _list_where_in(
        self,
        collection: str,
        field: str,
        values: list[Any],
        filter: StoreFilter | None = None,
    ) -> list[Any]:
        backing = self._store
        assert isinstance(backing, SyncStoreInQuery)
        return backing.listWhereIn(self._bind(collection), field, values, filter)

    def _ensure_index(self, collection: str, fields: str | Sequence[str]) -> None:
        backing = self._store
        assert isinstance(backing, SyncStoreIndexes)
        backing.ensureIndex(self._bind(collection), fields)

    def _bind(self, value: str) -> str:
        return f"{self._prefix}{value}"

    @property
    def meta(self) -> StoreMeta:
        return self._store.meta

    def get(self, key: str) -> Any:
        return self._store.get(self._bind(key))

    def set(self, key: str, value: Any) -> None:
        self._store.set(self._bind(key), value)

    def has(self, key: str) -> bool:
        return self._store.has(self._bind(key))

    def delete(self, key: str) -> bool:
        return self._store.delete(self._bind(key))

    def keys(self, prefix: str | None = None) -> list[str]:
        stored = self._store.keys(self._bind(prefix or ""))
        return [key[len(self._prefix) :] for key in stored]

    def list(self, collection: str, filter: StoreFilter | None = None) -> list[Any]:
        return self._store.list(self._bind(collection), filter)

    def getById(self, collection: str, id: str) -> Any:
        return self._store.getById(self._bind(collection), id)

    def put(self, collection: str, item: JsonObject) -> JsonObject:
        return self._store.put(self._bind(collection), item)

    def remove(self, collection: str, id: str) -> bool:
        return self._store.remove(self._bind(collection), id)

    def count(self, collection: str, filter: StoreFilter | None = None) -> int:
        return self._store.count(self._bind(collection), filter)


def namespace_store(store: SyncStore, namespace: str) -> NamespacedStore:
    """Return a view of `store` where every key and collection name is prefixed."""
    return NamespacedStore(store, namespace)
