/*
 * WASI WebGL2 context for three.cj.
 */

#ifndef BGFX_GLCONTEXT_WASI_H_HEADER_GUARD
#define BGFX_GLCONTEXT_WASI_H_HEADER_GUARD

#if BGFX_USE_WASM_WEBGL

namespace bgfx { namespace gl
{
	struct SwapChainGL;

	struct GlContext
	{
		GlContext()
			: m_current(NULL)
			, m_primary(NULL)
			, m_msaaContext(false)
		{
		}

		void create(const SwapChain& _swapChain, uint32_t _reset);
		void destroy();
		void resize(const SwapChain& _swapChain, uint32_t _reset);

		uint64_t getCaps() const;
		SwapChainGL* createSwapChain(void* _nwh, int32_t _width, int32_t _height);
		void destroySwapChain(SwapChainGL* _swapChain);
		void swap(SwapChainGL* _swapChain = NULL);
		void makeCurrent(SwapChainGL* _swapChain = NULL);

		void import();

		bool isValid() const
		{
			return NULL != m_primary;
		}

		SwapChainGL* m_current;
		SwapChainGL* m_primary;
		bool m_msaaContext;
	};
} /* namespace gl */ } // namespace bgfx

#endif // BGFX_USE_WASM_WEBGL

#endif // BGFX_GLCONTEXT_WASI_H_HEADER_GUARD
