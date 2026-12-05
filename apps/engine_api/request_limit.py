from starlette.responses import JSONResponse

class BoundedJson:
    """Bound JSON bodies before Starlette's request parser allocates them."""
    def __init__(self, app):
        self.app=app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] != "POST":
            await self.app(scope,receive,send)
            return

        async def fail(status):
            response=JSONResponse(
                {"error":{"code":"invalid_request","message":"Provide a small JSON request.","engine":None}},
                status_code=status,headers={"Cache-Control":"no-store"},
            )
            await response(scope,receive,send)

        headers=dict(scope["headers"])
        if headers.get(b"content-type",b"").split(b";",1)[0].strip().lower() != b"application/json":
            await fail(415)
            return
        data=bytearray()
        while True:
            message=await receive()
            if message["type"] == "http.disconnect":
                return
            chunk=message.get("body",b"")
            if len(data)+len(chunk) > 8192:
                await fail(413)
                return
            data.extend(chunk)
            if not message.get("more_body"):
                break
        consumed=False
        async def buffered():
            nonlocal consumed
            if consumed:
                return await receive()
            consumed=True
            return {"type":"http.request","body":bytes(data),"more_body":False}
        await self.app(scope,buffered,send)
