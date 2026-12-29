#include <new>

#include "../common/TracySocket.hpp"
#include "../common/TracyAlloc.hpp"

#ifndef TWLOG
#  include <stdio.h>
#  define TWLOG(...) do {} while( 0 )
#endif

// TCP 桥：浏览器 / WASI 没有原始 TCP，宿主通过 WebSocket 连到本地
// tracy_wasm_bridge.py（TCP<->WebSocket 中继），这里只保留与原生一致的
// 阻塞式字节流语义。
//   three_tracy_listen(port)                -> listenId (>=0)
//   three_tracy_accept(listenId)            -> connId (>=0)，阻塞到对端接入
//   three_tracy_connect(addr, port)         -> connId (>=0) 或 -1
//   three_tracy_send(connId, data, len)     -> len 或 -1
//   three_tracy_recv(connId, data, len, timeoutMs) -> 读到的字节数，超时/关闭返回 0
//   three_tracy_has_data(connId)            -> 1/0
//   three_tracy_close(id)                   -> void
extern "C" int  three_tracy_listen( uint16_t port );
extern "C" int  three_tracy_accept( int listenId );
extern "C" int  three_tracy_connect( const char* addr, uint16_t port );
extern "C" int  three_tracy_send( int connId, const void* data, int len );
extern "C" int  three_tracy_recv( int connId, void* data, int len, int timeoutMs );
extern "C" int  three_tracy_has_data( int connId );
extern "C" void three_tracy_close( int connId );

// 用户信息直接内置，避免宿主再为这几个常量维护导入。
extern "C" const char* three_tracy_user_login( void ) { return "wasm"; }
extern "C" const char* three_tracy_user_full_name( void ) { return "three.cj wasm"; }
extern "C" const char* three_tracy_hostname( void ) { return "browser"; }

// TRACY_FIBERS is not enabled for the wasm build yet.  The Cangjie facade
// still references these two entry points, so provide inert definitions.
extern "C" void ___tracy_fiber_enter( const char* ) {}
extern "C" void ___tracy_fiber_leave() {}

namespace tracy
{

Socket::Socket()
    : m_buf( nullptr )
    , m_bufPtr( nullptr )
    , m_sock( -1 )
    , m_bufLeft( 0 )
    , m_res( nullptr )
    , m_ptr( nullptr )
    , m_connSock( -1 )
{
}

Socket::Socket( int sock )
    : m_buf( nullptr )
    , m_bufPtr( nullptr )
    , m_sock( sock )
    , m_bufLeft( 0 )
    , m_res( nullptr )
    , m_ptr( nullptr )
    , m_connSock( -1 )
{
}

Socket::~Socket()
{
    Close();
}

bool Socket::Connect( const char* addr, uint16_t port )
{
    if( m_sock.load( std::memory_order_relaxed ) >= 0 ) return true;
    int sock = three_tracy_connect( addr ? addr : "127.0.0.1", port );
    if( sock < 0 ) return false;
    m_sock.store( sock, std::memory_order_relaxed );
    return true;
}

void Socket::Close()
{
    int sock = m_sock.exchange( -1 );
    if( sock >= 0 ) three_tracy_close( sock );
}

int Socket::Send( const void* buf, int len )
{
    int sock = m_sock.load( std::memory_order_relaxed );
    if( sock < 0 || len <= 0 ) return -1;
    int sent = three_tracy_send( sock, buf, len );
    TWLOG( "socket: send conn=%d len=%d sent=%d", sock, len, sent );
    return sent;
}

int Socket::GetSendBufSize()
{
    return 64 * 1024;
}

int Socket::ReadUpTo( void* buf, int len )
{
    int sock = m_sock.load( std::memory_order_relaxed );
    if( sock < 0 || len <= 0 ) return 0;
    return three_tracy_recv( sock, buf, len, 0 );
}

bool Socket::Read( void* buf, int len, int timeout )
{
    int sock = m_sock.load( std::memory_order_relaxed );
    if( sock < 0 || len <= 0 ) return false;

    char* ptr = static_cast<char*>( buf );
    int left = len;
    while( left > 0 )
    {
        int got = three_tracy_recv( sock, ptr, left, timeout );
        if( got <= 0 ) return false;
        ptr += got;
        left -= got;
    }
    return true;
}

bool Socket::ReadRaw( void* buf, int len, int timeout )
{
    int sock = m_sock.load( std::memory_order_relaxed );
    if( sock < 0 || len <= 0 ) return false;

    char* ptr = static_cast<char*>( buf );
    int left = len;
    while( left > 0 )
    {
        int got = three_tracy_recv( sock, ptr, left, timeout );
        if( got <= 0 ) return false;
        ptr += got;
        left -= got;
    }
    return true;
}

bool Socket::HasData()
{
    int sock = m_sock.load( std::memory_order_relaxed );
    return sock >= 0 && three_tracy_has_data( sock ) != 0;
}

bool Socket::IsValid() const
{
    return m_sock.load( std::memory_order_relaxed ) >= 0;
}

bool Socket::IsConnecting() const
{
    return false;
}

int Socket::RecvBuffered( void* buf, int len, int timeout )
{
    return Recv( buf, len, timeout );
}

int Socket::Recv( void* buf, int len, int timeout )
{
    int sock = m_sock.load( std::memory_order_relaxed );
    if( sock < 0 || len <= 0 ) return 0;
    int got = three_tracy_recv( sock, buf, len, timeout );
    if( got > 0 ) TWLOG( "socket: recv conn=%d len=%d got=%d", sock, len, got );
    return got;
}

bool Socket::ReadImpl( char*& buf, int& len, int timeout )
{
    int got = Recv( buf, len, timeout );
    if( got <= 0 ) return false;
    buf += got;
    len -= got;
    return true;
}

ListenSocket::ListenSocket()
    : m_sock( -1 )
{
}

ListenSocket::~ListenSocket()
{
    Close();
}

bool ListenSocket::Listen( uint16_t port, int )
{
    m_sock = three_tracy_listen( port );
    TWLOG( "socket: listen port=%u handle=%d", port, m_sock );
    return m_sock >= 0;
}

Socket* ListenSocket::Accept()
{
    int conn = three_tracy_accept( m_sock );
    if( conn < 0 ) return nullptr;
    TWLOG( "socket: accept listen=%d conn=%d", m_sock, conn );
    void* mem = tracy_malloc( sizeof( Socket ) );
    return new( mem ) Socket( conn );
}

void ListenSocket::Close()
{
    if( m_sock >= 0 )
    {
        three_tracy_close( m_sock );
        m_sock = -1;
    }
}

UdpBroadcast::UdpBroadcast()
    : m_sock( -1 )
    , m_addr( 0 )
{
}

UdpBroadcast::~UdpBroadcast()
{
    Close();
}

bool UdpBroadcast::Open( const char*, uint16_t )
{
    return false;
}

void UdpBroadcast::Close()
{
    m_sock = -1;
}

int UdpBroadcast::Send( uint16_t, const void*, int )
{
    return -1;
}

IpAddress::IpAddress()
    : m_number( 0 )
{
    m_text[0] = '\0';
}

IpAddress::~IpAddress() = default;

void IpAddress::Set( const struct sockaddr& )
{
    m_number = 0;
    m_text[0] = '\0';
}

UdpListen::UdpListen()
    : m_sock( -1 )
{
}

UdpListen::~UdpListen()
{
    Close();
}

bool UdpListen::Listen( uint16_t )
{
    return false;
}

void UdpListen::Close()
{
    m_sock = -1;
}

const char* UdpListen::Read( size_t& len, IpAddress&, int )
{
    len = 0;
    return nullptr;
}

}
