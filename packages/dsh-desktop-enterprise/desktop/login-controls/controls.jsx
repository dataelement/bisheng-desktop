import { renderToStaticMarkup } from 'react-dom/server'
import { Button } from 'login-primitives/Button.tsx'
import { Input } from 'login-primitives/Input.tsx'

export const markup = {
  server: renderToStaticMarkup(<>
    <label id="serverLabel" htmlFor="server" />
    <Input className="field" id="server" type="url" autoComplete="url" maxLength={2048} placeholder="https://enterprise.example" />
    <div className="actions">
      <Button id="login" variant="primary" />
      <Button id="reopen" variant="outline" hidden />
      <Button id="retry" variant="outline" hidden disabled />
      <Button id="cancel" hidden />
    </div>
  </>),
  confirmation: renderToStaticMarkup(<div id="httpConfirmation" hidden>
    <Input className="field" id="httpBase" type="url" dir="ltr" readOnly aria-labelledby="serverLabel" />
    <div className="actions">
      <Button id="confirmHttp" variant="primary" aria-describedby="status httpBase" />
      <Button id="dismissHttp" variant="outline" aria-describedby="status httpBase" />
    </div>
  </div>),
  manual: renderToStaticMarkup(<div id="manualGroup" hidden>
    <label id="codeLabel" htmlFor="code" />
    <Input className="field" id="code" type="password" autoComplete="off" maxLength={32768} />
    <div className="actions"><Button id="manual" variant="outline" /></div>
  </div>),
}
