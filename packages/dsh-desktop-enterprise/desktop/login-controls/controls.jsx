import { renderToStaticMarkup } from 'react-dom/server'
import { Button } from 'login-primitives/Button.tsx'
import { Input } from 'login-primitives/Input.tsx'
import { SegmentedTabs } from 'login-primitives/SegmentedTabs.tsx'

function modeSwitch(label, browser, password) {
  return renderToStaticMarkup(<SegmentedTabs label={label} value="password" items={[
    { id: 'modePassword', panelId: 'loginForm', value: 'password', label: password },
    { id: 'modeBrowser', panelId: 'loginForm', value: 'browser', label: browser },
  ]} />)
}

export const markup = {
  tabs: {
    zh: modeSwitch('登录方式', '浏览器授权', '账号密码'),
    en: modeSwitch('Sign-in method', 'Browser', 'Password'),
  },
  server: renderToStaticMarkup(<>
    <div id="loginFields">
      <label id="serverLabel" htmlFor="server" />
      <Input className="field" id="server" type="url" autoComplete="url" maxLength={2048} placeholder="https://enterprise.example" />
      <div id="passwordFields" className="reveal">
        <label id="accountLabel" htmlFor="account" />
        <Input className="field" id="account" maxLength={256} autoComplete="username" />
        <label id="passwordLabel" htmlFor="password" />
        <Input className="field" id="password" type="password" maxLength={256} autoComplete="current-password" />
        <div id="captchaRow" className="reveal" inert="">
          <label id="captchaLabel" htmlFor="captcha" />
          <div className="challenge">
            <Input className="field" id="captcha" maxLength={16} autoComplete="off" />
            <img id="captchaImage" alt="" /><Button id="captchaRefresh" />
          </div>
        </div>
      </div>
    </div>
    <p id="error" role="alert" />
    <div className="actions">
      <Button id="login" variant="primary" hidden />
      <Button id="passwordLogin" variant="primary" />
      <Button id="reopen" variant="outline" hidden />
      <Button id="retry" variant="outline" hidden disabled />
      <Button id="cancel" variant="outline" hidden />
    </div>
  </>),
  confirmation: renderToStaticMarkup(<div id="httpConfirmation" hidden>
    <label id="httpBaseLabel" htmlFor="httpBase" />
    <Input className="field" id="httpBase" type="url" dir="ltr" readOnly />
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
