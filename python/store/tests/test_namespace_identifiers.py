"""A namespace name is an identifier: U+0000 and a lone surrogate are refused."""

from __future__ import annotations

import pytest

from mirk.store import InMemoryStore, NamespaceError, namespace_store


@pytest.mark.parametrize("name", ["a\u0000b", "a\ud800b", "\udc00"])
def test_refuses_a_namespace_that_cannot_be_stored_faithfully(name: str) -> None:
    with pytest.raises(NamespaceError) as caught:
        namespace_store(InMemoryStore(), name)
    assert caught.value.code == "invalid-namespace"


def test_accepts_a_surrogate_pair_and_the_replacement_character() -> None:
    store = namespace_store(InMemoryStore(), "a\U0001f600b\ufffd")
    store.set("k", 1)
    assert store.get("k") == 1
