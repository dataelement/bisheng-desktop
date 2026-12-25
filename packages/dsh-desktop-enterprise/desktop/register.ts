import { registerUpdateProvider } from '../../../src/main/update/managed-update'
import { enterpriseUpdates } from './enterprise-updates'
import { registerDesktopProduct } from '../../../src/main/shell/product-runtime'
import { createEnterpriseProductRuntime } from './runtime'

registerUpdateProvider(enterpriseUpdates)
registerDesktopProduct(createEnterpriseProductRuntime)
