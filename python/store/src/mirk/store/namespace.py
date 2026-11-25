"""Namespace decorator: pure string prefixing over any store satisfying the port."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Literal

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


class NamespacedStore:
    """Prefixes every KV key and every collection name. Item ids are untouched.

    ``listWhereIn`` and ``ensureIndex`` are offered, over the namespace's own
    collections, exactly when the store underneath offers them.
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
