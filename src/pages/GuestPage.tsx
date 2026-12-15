import Wishes from '../components/Wishes'
import SubPageLayout from './SubPage'

export default function GuestPage() {
  return (
    <SubPageLayout>
      {({ invitation }) => <Wishes invitation={invitation} />}
    </SubPageLayout>
  )
}
