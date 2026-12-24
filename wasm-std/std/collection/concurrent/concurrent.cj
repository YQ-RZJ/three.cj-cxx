package std.collection.concurrent

import std.collection.*
import std.sync.*

public class ConcurrentHashMap<K, V> <: Iterable<(K, V)> where K <: Hashable & Equatable<K> {
    private let _mutex: Mutex = Mutex()
    private let _map: HashMap<K, V> = HashMap<K, V>()

    public init() {
    }

    public func add(key: K, value: V): Option<V> {
        synchronized(this._mutex) {
            return this._map.add(key, value)
        }
    }

    public func get(key: K): Option<V> {
        synchronized(this._mutex) {
            return this._map.get(key)
        }
    }

    public operator func [](key: K): V {
        synchronized(this._mutex) {
            return this._map[key]
        }
    }

    public func remove(key: K): Option<V> {
        synchronized(this._mutex) {
            return this._map.remove(key)
        }
    }

    public func contains(key: K): Bool {
        synchronized(this._mutex) {
            return this._map.contains(key)
        }
    }

    public prop size: Int64 {
        get() {
            synchronized(this._mutex) {
                return this._map.size
            }
        }
    }

    public func isEmpty(): Bool {
        return this.size == 0
    }

    public func clear(): Unit {
        synchronized(this._mutex) {
            this._map.clear()
        }
    }

    public func iterator(): Iterator<(K, V)> {
        synchronized(this._mutex) {
            let snapshot = ArrayList<(K, V)>()
            for (entry in this._map) {
                snapshot.add(entry)
            }
            return snapshot.iterator()
        }
    }
}

public class ConcurrentLinkedQueue<T> {
    private let _mutex: Mutex = Mutex()
    private let _items: ArrayList<T> = ArrayList<T>()

    public init() {
    }

    public func add(value: T): Unit {
        synchronized(this._mutex) {
            this._items.add(value)
        }
    }

    public func remove(): Option<T> {
        synchronized(this._mutex) {
            if (this._items.size == 0) {
                return None
            }
            let value = this._items[0]
            this._items.remove(0..1)
            return Some(value)
        }
    }

    public func peek(): Option<T> {
        synchronized(this._mutex) {
            if (this._items.size == 0) {
                return None
            }
            return Some(this._items[0])
        }
    }

    public func isEmpty(): Bool {
        synchronized(this._mutex) {
            return this._items.size == 0
        }
    }

    public prop size: Int64 {
        get() {
            synchronized(this._mutex) {
                return this._items.size
            }
        }
    }

    public func clear(): Unit {
        synchronized(this._mutex) {
            this._items.clear()
        }
    }
}
